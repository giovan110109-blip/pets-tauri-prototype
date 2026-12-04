import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { callImageProvider, generateAiCharacter, listAiModels, packAiSheet, prepareCharacterPng, readAiConnection, readAiProvider, readAiRequest, readCharacterRequest, type AiProvider, type AiRequest } from './ai-studio'
import { AiRoleBatch, readRoleBatchSpecs, ROLE_FRAME_WIDTH, ROLE_FRAME_HEIGHT } from './ai-role-batch'
import { createPetLifecycle, type PetLifecycle } from './pet-lifecycle'
import { isPhotoRoleFrame, isSocialPose, readSocialPhoto, socialRole, type SocialRecord } from './pet-social-contract'
import { buildVisitArt, flowerOfferName, isVisitArt } from './pet-visitor'
import {
  app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, powerMonitor, safeStorage, screen, shell, Tray,
  type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type Point, type Rectangle,
} from 'electron'
import { formatTime, getDueReminders, initialPersonalReminderRules, type Notice } from './schedule'
import { MAX_LOCAL_REMINDER_RULES, REMINDER_MOTIONS, readReminderConfig, readReminderRules, type ReminderConfig, type ReminderRule } from './reminder-config'
import { chatPresets, createPetChat, isChatMessageId, isGroupChatId, chatActionsForPoll, createTextMessageNudge, createReceivedHeartQueue, chatActionTimeLeft, type ChatMessage, type ChatSend } from './pet-chat'
import type { PetMotion } from './preload'
import { AuthError, createAccountSession } from './account-session'
import { DEFAULT_ROLE, ROLE_MOTIONS, type RoleVisual } from './roles'
import { RoleLibrary, readWebpDimensions } from './role-library'
import { encodeRoleReference, localRoleReferenceSheet, publicRoleReference, roleReferenceFrame, roleReferenceName } from './role-reference'
import { createOfficialActions } from './official-actions'
import { LocalActionLibrary, inspectActionSheet, type LocalActionSummary, type LocalActionVisual } from './local-actions'
import { RandomPublicActions } from './random-public-actions'
import { watchTyping } from './typing'
import { createWindowsUpdater } from './updates'
import { createUpdateWindow } from './update-window'
import { resolveBackendConfig } from './backend-config'
import { createChatAvatarCache } from './chat-avatar-cache'
import { createChatDataCache } from './chat-data-cache'
import { readProfileAvatar } from './profile-avatar'
import { fetchPetPresence, presenceScope } from './pet-presence'
import { createLocalAssemblies, isRoleReminderId, localActionId, roleAssemblyKey, STANDARD_REMINDER_IDS, validateRolePreferenceItems } from './role-action-assembly'
import { createQuickReminderPrefs, isPersonalReminderText } from './quick-reminder-prefs'
import { createPublicAssets, publicActionLocalId } from './public-assets'
import type { startDesktopMcp } from './pets-mcp'

const root = join(__dirname, '..')
const BUBBLE_MIN_HEIGHT = 133
const APP_BRAND = '醒酒器桌宠'
const { displayName } = JSON.parse(readFileSync(join(root, 'assets', 'pet.json'), 'utf8')) as {
  displayName: string
}

type AccountState = { mcpEnabled?: boolean; shown: string[]; localReminderRules?: ReminderRule[]; reminderEffectiveAt?: number; chatActions?: string[] }
type State = AccountState & { position?: Point }
const safeStrings = (value: unknown): string[] => Array.isArray(value) ? value.filter((x) => typeof x === 'string').slice(-12_000) : []
type DesktopNotice = Notice & { fromChat?: boolean; official?: boolean; action?: ChatMessage['reminderAction']; confirmConversation?: string }
type ChatMode = 'directory' | 'contacts' | 'heart'
const isConversationId = (value: unknown): value is string => typeof value === 'string' &&
  (/^(?:[a-f0-9]{24}:jingjing|pet-friends:[a-f0-9]{24}:[a-f0-9]{24})$/.test(value) || isGroupChatId(value))
const isPrivateConversation = (value: unknown): value is string => isConversationId(value) && !isGroupChatId(value)
const isSocialClientId = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const isFriendshipId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{24}:[a-f0-9]{24}$/.test(value)
const isFriendCode = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{16}$/i.test(value)
type Drag = {
  start: Point
  position: Point
  lastX: number
  moved: boolean
  motion?: 'runLeft' | 'runRight'
  notice?: DesktopNotice
}

// Keep the legacy Electron userData name so existing installs retain their local data.
app.setName('小眼镜桌宠')
const startFromTerminal = !app.isPackaged && process.env.npm_lifecycle_event === 'start'
let backend: ReturnType<typeof resolveBackendConfig> | undefined
try {
  backend = resolveBackendConfig({ packaged: app.isPackaged, root, override: process.env.PETS_API_ORIGIN })
  if (backend.profile) {
    const dir = join(app.getPath('userData') + '-dev', backend.profile)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    app.setPath('userData', dir)
  }
} catch (error) {
  backend = undefined
  console.error('无法加载桌宠后端配置：', error instanceof Error ? error.message : '未知错误')
  process.exitCode = 1
}
if (!backend) {
  app.exit(1)
} else if (!app.requestSingleInstanceLock()) {
  if (startFromTerminal) {
    console.log(`${displayName}已在运行，正在显示现有窗口。要加载最新代码，请退出桌宠后重新执行 npm start。`)
  }
  app.quit()
} else {
  const { origin } = backend
  app.whenReady().then(async () => {
    const lifecycle = createPetLifecycle(app)
    if (await lifecycle.start()) return
    start(origin, lifecycle)
  }).catch((error: unknown) => {
    console.error(error)
    app.quit()
  })
}

function start(origin: string, lifecycle: PetLifecycle) {
  app.dock?.hide()
  app.setAppUserModelId('com.giovan.glasses-pet')

  // Keep the workbench available for opted-in development only.
  const mcpSupported = process.platform === 'darwin' || process.platform === 'win32'
  const aiStudioEnabled = !app.isPackaged && process.env.PETS_ENABLE_AI_STUDIO === '1'
  const dataDir = app.getPath('userData')
  const stateFile = join(dataDir, 'state.json')
  const avatars = createChatAvatarCache(join(dataDir, 'chat-avatars'), origin)
  const roles = new RoleLibrary(dataDir, root)
  const actions = new LocalActionLibrary(dataDir, () => session.getAccount()?.id)
  const assemblies = createLocalAssemblies(dataDir)
  const publicAssets = createPublicAssets(origin)
  const randomPublicActions = new RandomPublicActions(join(dataDir,'random-public-actions'), publicAssets)
  let randomLocalActions: LocalActionSummary[] = []
  let publicWarm: Promise<void> | undefined
  let lastPublicWarm: { role: RoleVisual; owner: string; at: number } | undefined
  const randomScope = (visual: RoleVisual) => ({ id: visual.id, frameWidth: visual.cellWidth ?? 192, frameHeight: visual.cellHeight ?? 208 })

  function warmRandomActions() {
    const selected = role, owner = session.getAccount()?.id
    if (!owner || !rolePainted || quitting || publicWarm || pet.isDestroyed() || !pet.isVisible()) return
    if (lastPublicWarm?.role === selected && lastPublicWarm.owner === owner &&
        Date.now() - lastPublicWarm.at < 5 * 60_000) return
    lastPublicWarm = { role: selected, owner, at: Date.now() }
    publicWarm = randomPublicActions.refresh(randomScope(selected), () =>
      selected === role && owner === session.getAccount()?.id && !quitting).catch(() => {})
      .finally(() => {
        publicWarm = undefined
        if (selected !== role || owner !== session.getAccount()?.id) warmRandomActions()
      })
  }

  const actionRoleChecks = new Map<string, Promise<string | undefined>>()
  function readActionSource(id: string) {
    let result = actionRoleChecks.get(id)
    if (!result) {
      if (actionRoleChecks.size >= 96) actionRoleChecks.clear()
      result = publicAssets.manifest(id, 'action').then((asset) => asset.roleId, () => {
        if (actionRoleChecks.get(id) === result) actionRoleChecks.delete(id)
        return undefined
      })
      actionRoleChecks.set(id, result)
    }
    return result
  }
  async function belongsToRole(item: LocalActionSummary, roleId: string) {
    return !item.publicAssetId || (item.sourceRoleId ?? await readActionSource(item.publicAssetId)) === roleId
  }
  async function roleActionsList(roleId: string) {
    const items = await actions.list(roleId)
    const matches = await Promise.all(items.map((item) => belongsToRole(item, roleId)))
    return items.filter((_, i) => matches[i])
  }
  async function loadRoleAction(roleId: string, id: string) {
    const item = await actions.load(roleId, id)
    if (!await belongsToRole(item, roleId)) throw new Error('无法确认该动作属于当前角色，未播放。')
    return item
  }

  const quickReminderPrefs = createQuickReminderPrefs(dataDir)
  let actionCloudBusy = false
  const official = createOfficialActions(origin, readWebpDimensions)
  let officialScope = new AbortController()
  const state: State = { shown: [] }
  const accountCache: Record<string, AccountState> = Object.create(null)
  let local: AccountState = { shown: [] }
  let accountId: string | undefined
  try {
    const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as (Partial<State> & { local?: Partial<AccountState>; accounts?: Record<string, Partial<AccountState> & { reminderConfig?: ReminderConfig }> }) | null
    if (saved?.position && Number.isInteger(saved.position.x) && Number.isInteger(saved.position.y)) {
      state.position = saved.position
    }
    local = { shown: safeStrings(saved?.local?.shown ?? saved?.shown) }
    for (const [id, record] of Object.entries(saved?.accounts ?? {}).slice(0, 50)) {
      if (!/^[a-f0-9]{24}$/.test(id) || !record || typeof record !== 'object') continue
      const legacy = readReminderConfig(record.reminderConfig)
      // 仅迁移已下载到这台电脑上的旧缓存；新版不会再向服务端查询规则。
      const previousRules = readReminderRules(record.localReminderRules)
      accountCache[id] = {
        shown: safeStrings(record.shown),
        mcpEnabled: typeof record.mcpEnabled === 'boolean' ? record.mcpEnabled : undefined,
        localReminderRules: previousRules ?? (legacy?.revision ? initialPersonalReminderRules(legacy.rules) : undefined),
        reminderEffectiveAt: previousRules && typeof record.reminderEffectiveAt === 'number' &&
          Number.isSafeInteger(record.reminderEffectiveAt) && record.reminderEffectiveAt >= 0 ? record.reminderEffectiveAt : undefined,
        chatActions: safeStrings(record.chatActions).filter(isChatMessageId),
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(error)
  }

  function selectAccount(id?: string) {
    accountId = id
    const value = id ? accountCache[id] : local
    state.shown = value?.shown ?? []
    state.localReminderRules = value?.localReminderRules
    state.reminderEffectiveAt = value?.reminderEffectiveAt
    state.chatActions = value?.chatActions
    state.mcpEnabled = value?.mcpEnabled
  }

  function save() {
    const selected = { mcpEnabled: state.mcpEnabled, shown: state.shown, localReminderRules: state.localReminderRules, reminderEffectiveAt: state.reminderEffectiveAt, chatActions: state.chatActions }
    const priorAccount = accountId ? accountCache[accountId] : undefined
    if (accountId) accountCache[accountId] = selected
    else local = { shown: state.shown }
    try {
      mkdirSync(dataDir, { recursive: true })
      const temporary = `${stateFile}.tmp`
      writeFileSync(temporary, JSON.stringify({ position: state.position, local, accounts: accountCache }), { mode: 0o600 })
      renameSync(temporary, stateFile)
      return true
    } catch (error) {
      if (accountId) {
        if (priorAccount) accountCache[accountId] = priorAccount
        else delete accountCache[accountId]
      }
      console.error('桌宠配置保存失败', error)
      return false
    }
  }

  const icon = nativeImage.createFromPath(join(root, 'assets', 'icon.png'))
  const windowOptions = {
    icon,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  }

  const pet = new BrowserWindow({
    ...windowOptions,
    width: 136,
    height: 216,
    acceptFirstMouse: true,
    webPreferences: { ...windowOptions.webPreferences, backgroundThrottling: false },
  })
  const bubble = new BrowserWindow({
    ...windowOptions,
    width: 290,
    height: BUBBLE_MIN_HEIGHT,
    webPreferences: { ...windowOptions.webPreferences, backgroundThrottling: false },
  })
  function configureMacOverlay(window: BrowserWindow, relativeLevel = 0) {
    if (process.platform !== 'darwin') return
    // 置顶不等于跨 Space；所有浮层都要在第一次显示前允许加入全屏空间。
    window.setAlwaysOnTop(true, 'floating', relativeLevel)
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  configureMacOverlay(pet)
  configureMacOverlay(bubble, 1)
  for (const window of [pet, bubble]) {
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  }

  const workArea = screen.getPrimaryDisplay().workArea
  placePet(state.position ?? {
    x: workArea.x + workArea.width - pet.getBounds().width - 24,
    y: workArea.y + workArea.height - pet.getBounds().height - 20,
  })
  function revealPet() {
    pet.show()
    if (process.platform === 'darwin') app.focus({ steal: true })
  }

  pet.once('ready-to-show', () => {
    if (startFromTerminal) {
      revealPet()
      console.log(`${displayName}已启动。可右键桌宠，选择「退出」结束运行。`)
    } else {
      pet.showInactive()
    }
  })
  void pet.loadFile(join(root, 'ui', 'pet.html'))

  const traySize = process.platform === 'darwin' ? 18 : 24
  const trayIcon = icon.resize({ height: traySize })
  const trayUnreadIcon = nativeImage.createFromPath(join(root, 'assets', 'icon-unread.png')).resize({ height: traySize })
  const tray = new Tray(trayIcon)
  tray.setToolTip(APP_BRAND)

  const queue: DesktopNotice[] = []
  let active: DesktopNotice | undefined
  let bubbleLoaded = false
  let quitting = false
  let mcpSettings: BrowserWindow | undefined
  let codexRegistration: AbortController | undefined
  let desktopMcp: ReturnType<typeof startDesktopMcp> | undefined
  let mcpOwner: string | undefined
  let mcpStatus: 'off' | 'starting' | 'ready' | 'error' = 'off'
  let typing = false
  let drag: Drag | undefined
  let dismissTimer: ReturnType<typeof setTimeout> | undefined
  let desktopToast: { window: BrowserWindow; ready: Promise<void>; timer?: ReturnType<typeof setTimeout> } | undefined
  let visitorWindow: BrowserWindow | undefined
  let visitorTimer: ReturnType<typeof setTimeout> | undefined
  let socialCheckedAt = 0
  let socialNotificationFloor: number | undefined
  let chatSleeping = false
  let socialAvailable: boolean | undefined
  let socialPoll: Promise<void> | undefined
  let chatWindow: BrowserWindow | undefined
  let chatMode: ChatMode | undefined
  // null means the legacy single conversation is visible; undefined means directory/contacts.
  let accountWindow: BrowserWindow | undefined
  let reminderWindow: { window: BrowserWindow; accountId: string } | undefined
  let profileWindow: BrowserWindow | undefined
  let profileBusy = false
  let rolePicker: BrowserWindow | undefined
  let actionsWindow: BrowserWindow | undefined
  let aiStudioWindow: BrowserWindow | undefined
  let aiStudioOwner: BrowserWindow | undefined
  let aiStudioInitialRole: string | undefined
  let aiStudioReferenceBusy = false
  let aiStudioBusy: AbortController | undefined
  let aiStudioDraft: { id: string; roleId: string; frameWidth: number; frameHeight: number; spec: AiRequest; bytes: Buffer } | undefined
  let aiStudioSaving = false
  let aiCharacterReference: {id: string; bytes: Buffer} | undefined
  let aiRoleBatch: AiRoleBatch | undefined
  const aiCharacterCandidates = new Map<string,{name: string; bytes: Buffer}>()
  const confirmations = new Map<BrowserWindow, { channel: string; id: string; finish: (accepted: boolean) => void }>()
  let actionsTarget: RoleVisual | undefined
  let menuActions: LocalActionSummary[] = []
  let queuedLocalAction: LocalActionVisual | undefined
  let roleOperation = false
  let roleEpoch = 0
  let rolePainted = false
  let roleCheck: { id: string; activate: boolean; finish: (ok: boolean) => void } | undefined
  let loginRequest: AbortController | undefined
  let registerRequest: AbortController | undefined
  let registerAvatar: Awaited<ReturnType<typeof readProfileAvatar>> | undefined
  let registerMode = false
  let selectingRegisterAvatar = false
  let registerPickGeneration = 0
  let chatUnread = false
  let trayHasUnread = false
  const session = createAccountSession(join(dataDir, 'account-session.bin'), accountChanged, origin, profileChanged)
  const chatCache = createChatDataCache(join(dataDir, 'chat-data'), () => session.getAccount()?.id)
  selectAccount(session.getAccount()?.id)
  let role = roles.current(session.getAccount())
  const updates = createWindowsUpdater({
    refreshMenu: () => { if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible()) },
    getToken: session.getToken,
    login: openAccount,
    verify: session.verify,
    anchor: () => pet.isDestroyed() ? undefined : pet.getBounds(),
  })
  const desktopFeedback = createUpdateWindow(() => pet.isDestroyed() ? undefined : pet.getBounds(), true)
  let petCanShowIncomingActions = false
  const textNudge = createTextMessageNudge()
  const receivedHearts = createReceivedHeartQueue()
  const receivedConfirmations = createReceivedHeartQueue()
  let incomingAttempt = 0
  let incomingAction: { attempt: number; heartId?: string; confirmationId?: string; timer: ReturnType<typeof setTimeout>; started: boolean } | undefined
  const chat = createPetChat({
    origin,
    cache: chatCache,
    getToken: session.getToken,
    verifyAccess: session.verify,
    isOpen: () => Boolean(chatWindow?.isVisible()),
    onUnread: (unread) => {
      if (chatUnread === unread) return
      chatUnread = unread
      syncChatBadge()
    },
    onHistoryActions: queueChatActions,
    onDirectoryChanged: () => {
      if (chatWindow?.isVisible()) chatWindow.webContents.send('pet:chat-directory-changed')
    },
    onPoll: (data) => {
      if (data.notificationFloor !== undefined) socialNotificationFloor = data.notificationFloor
      textNudge.receive(data)
      if (chatWindow?.isVisible()) {
        const displayed = new Map(data.messages.map((row) => [row.id, row]))
        for (const row of data.sync?.messages ?? []) displayed.set(row.id, row)
        if (displayed.size) chatWindow.webContents.send('pet:chat-messages', [...displayed.values()])
        if (data.sync?.reset) chatWindow.webContents.send('pet:chat-sync-reset')
        if (data.conversations || data.incomingRequests) {
          chatWindow.webContents.send('pet:chat-conversations', data.conversations ?? [], data.incomingRequests ?? [])
        }
      }
      const confirmations = data.recentConfirmations ?? []
      if (confirmations.length && chatWindow?.isVisible()) chatWindow.webContents.send('pet:chat-confirmations', confirmations)
      const quietConfirmations: string[] = []
      let mayAnimateConfirmation = petCanShowIncomingActions && pet.isVisible() && !pet.webContents.isLoadingMainFrame() &&
        !drag && !typing && !active && !incomingAction && !receivedHearts.next()
      for (const row of confirmations) {
        if (row.sender !== 'pet' || row.kind !== 'reminder' || !row.confirmedAt || state.chatActions?.includes(row.id)) continue
        const remaining = chatActionTimeLeft(row.confirmedAt, data.serverTime)
        if (remaining <= 0 || (data.notificationFloor !== undefined && Date.parse(row.confirmedAt) <= data.notificationFloor)) continue
        // 忙碌、隐藏或同批多条时只更新卡片，不留一串待播动作。
        if (mayAnimateConfirmation) {
          receivedConfirmations.enqueue(row.id, Date.now() + Math.min(remaining, 1_600))
          mayAnimateConfirmation = false
        } else quietConfirmations.push(row.id)
      }
      if (quietConfirmations.length) recordChatActions(quietConfirmations)
      // 另一台电脑先确认时，当前电脑气泡不再保留可点击的回执。
      for (const row of confirmations) {
        if (!row.confirmedAt || row.sender !== 'admin') continue
        for (let index = queue.length - 1; index >= 0; index--) {
          if (queue[index].confirmConversation === row.conversationId && queue[index].reminder.id === row.id) queue.splice(index, 1)
        }
        if (active?.confirmConversation === row.conversationId && active?.reminder.id === row.id) dismiss()
      }
      if (data.sync?.social || data.sync?.reset || data.messages.some((row) => row.social) ||
          (!data.sync && Date.now() - socialCheckedAt >= 60_000) || !socialCheckedAt) {
        void syncSocial(Boolean(data.sync?.social || data.messages.some((row) => row.social)))
      }
      queueChatActions(chatActionsForPoll(data), data.serverTime)
    },
  })

  function queueChatActions(messages: ChatMessage[], serverTime: number) {
    for (const message of messages) playChatAction(message, serverTime)
    showNext()
  }

  function closeVisitor() {
    clearTimeout(visitorTimer)
    const current = visitorWindow
    visitorWindow = undefined
    if (current && !current.isDestroyed()) current.destroy()
  }

  function showVisit(item: SocialRecord, phase: 'enter' | 'leave') {
    if (quitting || visitorWindow || !pet.isVisible() || drag || typing || active) return false
    const visitArt = isVisitArt(item.visitArt) ? item.visitArt : undefined
    if (!socialRole(item.roleId) && !(item.roleId === 'local-custom' &&
        (visitArt || item.roleFrame?.startsWith('data:image/webp;base64,') && item.roleFrame.length <= 240_023))) return false
    const pos = pet.getBounds()
    const area = screen.getDisplayMatching(pos).workArea
    const targetX = Math.round(pos.x + pos.width / 2 - area.x)
    const targetY = Math.round(pos.y + pos.height - area.y - 7)
    const window = new BrowserWindow({
      ...windowOptions, ...area, focusable: false, movable: false, resizable: false, acceptFirstMouse: false,
    })
    visitorWindow = window
    configureMacOverlay(window, 0)
    window.setIgnoreMouseEvents(true)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.once('did-finish-load', () => {
      if (visitorWindow !== window || !pet.isVisible() || quitting) { if (visitorWindow === window) closeVisitor(); return }
      window.webContents.send('pet:social-visit', { id: item.id, roleId: item.roleId, roleFrame: item.roleFrame, visitArt, phase, targetX, targetY })
      window.showInactive()
    })
    window.on('closed', () => {
      if (visitorWindow === window) {
        visitorWindow = undefined
        clearTimeout(visitorTimer)
      }
    })
    visitorTimer = setTimeout(() => { if (visitorWindow === window) closeVisitor() }, 5_000)
    void window.loadFile(join(root, 'ui', 'pet-visitor.html')).catch(() => { if (visitorWindow === window) closeVisitor() })
    return true
  }

  async function syncSocial(force = false) {
    if (socialPoll || !session.getToken() || quitting) return
    if (!force && socialCheckedAt && Date.now() - socialCheckedAt < 60_000) return
    const token = session.getToken()
    socialCheckedAt = Date.now()
    const run = (async () => {
      if (socialAvailable !== true) {
        const capability = await chat.socialCapabilities()
        if (token !== session.getToken()) return
        socialAvailable = capability.ok && capability.data.version === 1
        if (!socialAvailable) return
      }
      if (chatWindow?.isVisible()) chatWindow.webContents.send('pet:social-changed')
      const recent = await chat.socialRecent()
      if (token !== session.getToken() || !recent.ok || !Array.isArray(recent.data.items)) return
      for (const item of recent.data.items) {
        if (item.type !== 'visit' || item.mine || !isChatMessageId(item.id) || state.chatActions?.includes(item.id)) continue
        recordChatAction(item.id)
        // 不积压访客动画；看过或忙时跳过的访客都可从卡片手动播放。
        if (chatSleeping || (socialNotificationFloor !== undefined && Date.parse(item.createdAt) <= socialNotificationFloor) ||
            chatActionTimeLeft(item.createdAt, Date.now()) <= 0) continue
        if (item.roleId !== 'local-custom' && !item.hasVisitArt) { showVisit(item, 'enter'); continue }
        if (!isPrivateConversation(item.conversationId)) continue
        const detail = await chat.socialRecord(item.conversationId, item.id)
        if (token !== session.getToken()) return
        if (detail.ok && detail.data.id === item.id && detail.data.type === 'visit' &&
            detail.data.canReplay && !chatSleeping && (socialNotificationFloor === undefined || Date.parse(item.createdAt) > socialNotificationFloor) &&
            chatActionTimeLeft(item.createdAt, Date.now()) > 0) showVisit(detail.data, 'enter')
      }
    })().finally(() => { if (socialPoll === run) socialPoll = undefined })
    socialPoll = run
    return run
  }

  function profileChanged() {
    if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible())
    if (chatWindow && !chatWindow.isDestroyed()) chatWindow.webContents.send('pet:profile-changed')
  }

  function accountChanged() {
    profileWindow?.close()
    reminderWindow?.window.close()
    desktopToast?.window.destroy()
    closeVisitor()
    socialCheckedAt = 0
    socialNotificationFloor = undefined
    socialAvailable = undefined
    socialPoll = undefined
    save()
    officialScope.abort()
    officialScope = new AbortController()
    official.clear()
    selectAccount(session.getAccount()?.id)
    mcpSettings?.close()
    syncDesktopMcp()
    queuedLocalAction = undefined
    menuActions = []
    randomLocalActions = []
    void refreshActions()
    lastCheck = accountReminderSince = Date.now()
    queue.length = 0
    clearTimeout(incomingAction?.timer)
    incomingAction = undefined
    receivedHearts.clear()
    receivedConfirmations.clear()
    textNudge.clear()
    active = undefined
    drag = undefined
    clearTimeout(dismissTimer)
    if (!bubble.isDestroyed()) bubble.hide()
    chatWindow?.destroy()
    rolePicker?.close()
    aiStudioWindow?.close()
    actionsWindow?.close()
    roleCheck?.finish(false)
    chat.accessChanged()
    updates.accessChanged()
    if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible())
    void restoreAccountRole()
    checkReminders()
  }

  function openRolePicker() {
    if (quitting || !session.getAccount()) return
    if (rolePicker) { rolePicker.focus(); return }
    const window = new BrowserWindow({
      ...windowOptions, width: 414, height: 500, transparent: true, hasShadow: false, backgroundColor: '#00000000',
    })
    rolePicker = window
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    const cancelConfirmation = () => confirmations.get(window)?.finish(false)
    window.webContents.on('did-start-loading', cancelConfirmation)
    window.webContents.on('render-process-gone', cancelConfirmation)
    window.on('closed', () => {
      cancelConfirmation()
      if (rolePicker === window) rolePicker = undefined
    })
    void window.loadFile(join(root, 'ui', 'role-picker.html')).catch(() => window.destroy())
  }

  function verifyRoleVisual(visual: RoleVisual, activate = false): Promise<boolean> {
    if (pet.isDestroyed() || pet.webContents.isLoadingMainFrame() || (!activate && roleCheck?.activate)) return Promise.resolve(false)
    roleCheck?.finish(false)
    return new Promise((resolve) => {
      const id = crypto.randomUUID()
      const timer = setTimeout(() => finish(false), 7000)
      function finish(ok: boolean) {
        clearTimeout(timer)
        if (roleCheck?.id === id) {
          roleCheck = undefined
          if (!ok && !pet.isDestroyed() && !pet.webContents.isLoadingMainFrame()) pet.webContents.send('pet:cancel-role-check', id)
        }
        resolve(ok)
      }
      roleCheck = { id, activate, finish }
      pet.webContents.send('pet:check-role', id, visual, activate)
    })
  }

  async function showRole(visual: RoleVisual, epoch: number, bootstrap = true) {
    if (epoch !== roleEpoch || !await verifyRoleVisual(visual, true) || epoch !== roleEpoch || pet.isDestroyed()) return false
    applyRole(visual)
    const token = session.getToken()
    if (bootstrap && token) void official.reportRole(token, visual.id, officialScope.signal, 'bootstrap')
    return true
  }

  async function restoreAccountRole() {
    const epoch = ++roleEpoch
    const account = session.getAccount()
    const wanted = roles.current(account)
    if (await showRole(wanted, epoch) || epoch !== roleEpoch || pet.isDestroyed() || pet.webContents.isLoadingMainFrame()) return
    const fallback = roles.fallback(account)
    if (fallback.id !== wanted.id && await showRole(fallback, epoch)) return
    if (!rolePainted && wanted.id !== DEFAULT_ROLE.id) await showRole(DEFAULT_ROLE, epoch)
  }

  function applyRole(visual: RoleVisual) {
    role = visual
    rolePainted = true
    petCanShowIncomingActions = true
    queuedLocalAction = undefined
    menuActions = []
    randomLocalActions = []
    void refreshActions()
    if (pet.isDestroyed()) return
    if (active) playNoticeMotion(active)
    syncPetVisibility(pet.isVisible())
    if (rolePicker && !rolePicker.isDestroyed()) rolePicker.webContents.send('pet:role-current-changed')
    showNext()
  }

  async function refreshActions() {
    const id = role.id, owner = session.getAccount()?.id
    const entries = owner ? await roleActionsList(id).catch(() => []) : []
    if (role.id !== id || session.getAccount()?.id !== owner || quitting) return
    let equipped = new Set<string>()
    if (owner) {
      try { equipped = new Set(assemblies.read(owner, id).map((entry) => entry.id)) } catch { /* 不把设置错误扩散到托盘。 */ }
    }
    // 保留旧版仅本机动作。新公开素材下载只是缓存，须装配才进入桌面菜单。
    randomLocalActions = entries
    menuActions = entries.filter((entry) => !entry.publicAssetId || equipped.has(entry.id))
    warmRandomActions()
    if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible())
  }

  function openActionLibrary(id = role.id) {
    if (quitting || !session.getAccount()) return
    if (actionsWindow && actionsTarget?.id === id) { actionsWindow.focus(); return }
    let target
    try { target = roles.candidate(id) } catch { return }
    actionsWindow?.close()
    const window = new BrowserWindow({
      ...windowOptions, width: 430, height: 554, transparent: true, hasShadow: false, backgroundColor: '#00000000',
    })
    actionsWindow = window
    actionsTarget = target
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => {
      if (actionsWindow === window) {
        actionsWindow = undefined
        actionsTarget = undefined
        if (aiStudioOwner === window) aiStudioWindow?.close()
      }
    })
    void window.loadFile(join(root, 'ui', 'local-actions.html'), {
      query: { roleId: target.id, roleName: target.displayName, ...(aiStudioEnabled ? { aiStudio: '1' } : {}) },
    }).catch(() => window.destroy())
  }

  function openAiStudioPreview(owner?: BrowserWindow) {
    if (!aiStudioEnabled || quitting || !session.getAccount() || (owner && (owner !== actionsWindow || owner.isDestroyed()))) return
    if (aiStudioWindow && !aiStudioWindow.isDestroyed()) {
      aiStudioWindow.focus()
      return
    }
    const anchor = owner ?? pet
    if (anchor.isDestroyed()) return
    const area = screen.getDisplayMatching(anchor.getBounds()).workArea
    const width = Math.min(1120, Math.max(320, area.width - 32))
    const height = Math.min(870, Math.max(400, area.height - 32))
    const window = new BrowserWindow({
      // A floating action library must not become the native parent of the workbench.
      icon, title: '醒酒器 · AI 创作', alwaysOnTop: false, show: false, backgroundColor: '#f2eae0',
      width, height, minWidth: Math.min(width, 440), minHeight: Math.min(height, 400),
      x: area.x + Math.max(0, Math.round((area.width - width) / 2)),
      y: area.y + Math.max(0, Math.round((area.height - height) / 2)),
      webPreferences: {
        preload: join(__dirname, 'ai-studio-preload.js'),
        contextIsolation: true, sandbox: true, nodeIntegration: false, partition: 'pets-ai-studio-preview',
      },
    })
    aiStudioWindow = window
    aiStudioOwner = owner
    aiStudioInitialRole = (owner ? actionsTarget?.id : undefined) ?? role.id
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const cancelConfirmation = () => confirmations.get(window)?.finish(false)
    window.webContents.on('did-start-loading', cancelConfirmation)
    window.webContents.on('render-process-gone', cancelConfirmation)
    window.once('closed', cancelConfirmation)
    let restoreOwner = false
    window.once('ready-to-show', () => {
      if (aiStudioWindow !== window || window.isDestroyed()) return
      // While editing, don't let the floating launcher cover the regular window.
      if (owner && !owner.isDestroyed() && owner.isVisible()) {
        restoreOwner = true
        owner.hide()
      }
      window.show()
    })
    window.on('closed', () => {
      if (aiStudioWindow === window) {
        aiStudioWindow = undefined
        aiStudioOwner = undefined
        aiStudioInitialRole = undefined
        aiStudioBusy?.abort()
        aiStudioDraft = undefined
        aiCharacterReference = undefined
        aiCharacterCandidates.clear()
        aiRoleBatch = undefined
        if (restoreOwner && owner && actionsWindow === owner && !owner.isDestroyed() && !quitting && session.getAccount()) {
          owner.showInactive()
        }
      }
    })
    void window.loadFile(join(root, 'ui', 'ai-studio.html')).catch(() => {
      if (!window.isDestroyed()) window.destroy()
    })
  }

  async function requestLocalAction(id: string) {
    const accountId = session.getAccount()?.id
    if (!accountId) return
    const idOfRole = role.id
    const visual = await loadRoleAction(idOfRole, id).catch(() => undefined)
    if (session.getAccount()?.id !== accountId || role.id !== idOfRole || quitting) return
    if (!visual) {
      showDesktopToast('动作无法播放。请在动作库检查素材。', 'warning')
      return
    }
    queuedLocalAction = visual
    showNext()
  }

  function openPersonalReminders() {
    const owner = session.getAccount()?.id
    if (quitting || !owner || owner !== accountId) return
    if (reminderWindow?.accountId === owner) { reminderWindow.window.focus(); return }
    reminderWindow?.window.close()
    const area = screen.getDisplayMatching(pet.getBounds()).workArea
    const window = new BrowserWindow({
      ...windowOptions, width: Math.min(398, Math.floor(area.width)), height: Math.min(500, Math.floor(area.height)),
      transparent: true, hasShadow: false, backgroundColor: '#00000000',
    })
    reminderWindow = { window, accountId: owner }
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => { if (reminderWindow?.window === window) reminderWindow = undefined })
    void window.loadFile(join(root, 'ui', 'personal-reminders.html')).catch(() => window.destroy())
  }

  function isPersonalReminderWindow(event: IpcMainEvent | IpcMainInvokeEvent) {
    return Boolean(accountId && reminderWindow?.accountId === accountId && session.getAccount()?.id === accountId &&
      !quitting && fromWindow(event, reminderWindow.window))
  }

  ipcMain.on('pet:personal-reminders-close', (event) => {
    if (isPersonalReminderWindow(event)) reminderWindow?.window.close()
  })
  ipcMain.handle('pet:personal-reminders-list', async (event) => {
    if (!isPersonalReminderWindow(event) || !accountId) return { ok: false, message: '请重新登录后打开定时提醒。' }
    const owner = accountId, selected = role.id
    let entries: LocalActionSummary[] = []
    try {
      const enabled = new Set(assemblies.read(owner, selected).filter((item) => item.forTimer).map((item) => item.id))
      if (enabled.size) entries = (await roleActionsList(selected)).filter((item) => enabled.has(item.id))
    } catch { /* 动作索引损坏也不影响原定时设置。 */ }
    if (!isPersonalReminderWindow(event) || owner !== accountId || selected !== role.id)
      return { ok: false, message: '账号或角色已变，请重试。' }
    return { ok: true, rules: state.localReminderRules ?? initialPersonalReminderRules(),
      motions: REMINDER_MOTIONS, actions: entries.map(({id, roleId, name}) => ({id, roleId, name})),
      limit: MAX_LOCAL_REMINDER_RULES }
  })
  ipcMain.handle('pet:personal-reminders-save', (event, raw: unknown) => {
    if (!isPersonalReminderWindow(event)) return { ok: false, message: '请重新登录后打开定时提醒。' }
    const rules = readReminderRules(raw)
    if (!rules) return { ok: false, message: '提醒内容或时间不符合要求，请检查后重试。' }
    const previousRules = state.localReminderRules
    const former = new Map(previousRules?.map(({id, localAction}) => [id, localAction]))
    if (rules.some(({id, localAction}) => localAction &&
        (former.get(id)?.roleId !== localAction.roleId || former.get(id)?.id !== localAction.id) &&
        (role.id !== localAction.roleId || !accountId || !assemblies.forTimer(accountId, role.id, localAction.id)))) {
      return { ok: false, message: '该动作未装配到当前角色的定时提醒。请刷新后重试。' }
    }
    const previousEffectiveAt = state.reminderEffectiveAt
    if (JSON.stringify(rules) === JSON.stringify(previousRules ?? initialPersonalReminderRules())) return { ok: true, rules }
    state.localReminderRules = rules
    state.reminderEffectiveAt = Date.now()
    if (!save()) {
      state.localReminderRules = previousRules
      state.reminderEffectiveAt = previousEffectiveAt
      return { ok: false, message: '无法保存到本机，请检查磁盘后重试。' }
    }
    // 只移除未弹出的本地定时提醒；好友发来的提醒不受个人设置影响。
    for (let index = queue.length - 1; index >= 0; index--) {
      if (!queue[index].fromChat) queue.splice(index, 1)
    }
    return { ok: true, rules }
  })

  function openProfile() {
    if (quitting) return
    if (!session.getAccount()) { openAccount(); return }
    if (profileWindow) { profileWindow.focus(); return }
    const window = new BrowserWindow({
      ...windowOptions, width: 398, height: 500, transparent: true, hasShadow: false, backgroundColor: '#00000000',
    })
    profileWindow = window
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => { if (profileWindow === window) profileWindow = undefined })
    void window.loadFile(join(root, 'ui', 'profile.html')).catch(() => window.destroy())
  }

  async function profileView(expectedToken = session.getToken()) {
    const account = session.getAccount()
    if (!account || !expectedToken || expectedToken !== session.getToken()) return { ok: false, message: '请先登录桌宠账号。' } as const
    let avatarSrc: string | undefined
    if (account.avatar) {
      const url = URL.parse(account.avatar, origin)
      if (url) avatarSrc = await avatars.get(account.id, 'pet', url.href, '__profile__')
    }
    if (expectedToken !== session.getToken()) return { ok: false, message: '账号已切换，请重新打开个人资料。' } as const
    return { ok: true, username: account.username, nickname: account.nickname ?? '', bio: account.bio ?? '', avatarSrc } as const
  }

  function openAccount(passwordChangedFor?: string) {
    if (quitting) return
    if (passwordChangedFor) accountWindow?.close()
    if (accountWindow) { accountWindow.focus(); return }
    const window = new BrowserWindow({
      ...windowOptions, width: 382, height: 326, transparent: false, hasShadow: true, backgroundColor: '#fffcf7',
    })
    accountWindow = window
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => {
      if (accountWindow === window) {
        accountWindow = undefined
        registerMode = false
        registerAvatar = undefined
        registerPickGeneration++
        registerRequest?.abort()
        registerRequest = undefined
        loginRequest?.abort()
        loginRequest = undefined
      }
    })
    const options = passwordChangedFor ? { query: { passwordChanged: '1', username: passwordChangedFor } } : undefined
    void window.loadFile(join(root, 'ui', 'account.html'), options).catch(() => window.destroy())
  }

  function syncChatBadge() {
    if (quitting || pet.isDestroyed()) return
    const visible = pet.isVisible()
    const trayUnread = !visible && chatUnread
    if (trayUnread !== trayHasUnread) {
      trayHasUnread = trayUnread
      tray.setImage(trayUnread ? trayUnreadIcon : trayIcon)
      tray.setToolTip(trayUnread ? APP_BRAND + ' · 有未读消息' : APP_BRAND)
    }
    pet.webContents.send('pet:chat-unread', visible && chatUnread)
  }

  function recordChatActions(ids: string[]) {
    state.chatActions = [...new Set([...(state.chatActions ?? []), ...ids])].slice(-256)
    save()
  }

  function recordChatAction(id: string) { recordChatActions([id]) }

  function playChatAction(message: ChatMessage, serverTime: number) {
    if (state.chatActions?.includes(message.id) || (active?.fromChat && active.reminder.id === message.id) ||
        queue.some((item) => item.fromChat && item.reminder.id === message.id)) return
    if (message.kind === 'reminder' && message.confirmedAt) return
    const expiresAt = Date.now() + chatActionTimeLeft(message.createdAt, serverTime)
    if (message.kind === 'heart') {
      receivedHearts.enqueue(message.id, expiresAt)
    } else {
      const preset = message.preset && Object.hasOwn(chatPresets, message.preset) ? message.preset : undefined
      const knock = message.interaction === 'knock'
      const text = message.kind === 'reminder' && typeof message.text === 'string' ? message.text.trim().slice(0, 150) : ''
      if (!preset && !text && !knock) return
      const now = new Date()
      const title = message.senderName || '对方'
      queue.push({
        fromChat: true, expiresAt, official: !!message.reminderId && !preset && !knock, action: message.reminderAction,
        confirmConversation: message.kind === 'reminder' && !message.confirmedAt &&
          isConversationId(message.conversationId) && !isGroupChatId(message.conversationId) ? message.conversationId : undefined,
        reminder: {
          id: message.id,
          motion: knock ? 'lookAround' : preset ?? 'wave',
          time: formatTime(now.getHours(), now.getMinutes()),
          title,
          body: knock ? `${title} 敲敲你` : `${title} 提醒你${preset ? chatPresets[preset] : '：' + text}`,
        },
      })
    }
  }

  function playMotion(motion: PetMotion, reminder?: boolean) {
    if (reminder) pet.webContents.send('pet:motion', motion, true)
    else pet.webContents.send('pet:motion', motion)
  }

  function playNoticeMotion(notice: DesktopNotice) {
    const selected = role
    const token = session.getToken()
    const owner = accountId
    const visible = () => active === notice && role === selected && accountId === owner &&
      session.getToken() === token && !pet.isDestroyed() && pet.isVisible() && !drag
    const localAction = notice.reminder.localAction
    if (localAction) {
      if (!owner || role.id !== localAction.roleId || !assemblies.forTimer(owner, role.id, localAction.id)) return
      void loadRoleAction(role.id, localAction.id).then((visual) => {
        if (visible() && assemblies.forTimer(owner, selected.id, localAction.id)) pet.webContents.send('pet:local-action', visual)
      }).catch(() => {})
      return
    }
    if (!notice.official) {
      const motion = notice.reminder.motion
      if (motion && (!selected.motions || Object.hasOwn(selected.motions, motion))) playMotion(motion)
      return
    }
    const ref = notice.action
    if (!ref || !token || ref.roleKey !== selected.id) return
    if (ref.motion) {
      const motion = ref.motion
      if (ROLE_MOTIONS.includes(motion) && (!selected.motions || Object.hasOwn(selected.motions, motion))) playMotion(motion as PetMotion, true)
      return
    }
    async function load() {
      if (ref?.assetId) {
        try {
          const item = await publicAssets.manifest(ref.assetId, 'action')
          if (item.roleId !== selected.id || item.frameWidth !== (selected.cellWidth ?? 192) || item.frameHeight !== (selected.cellHeight ?? 208) ||
              !item.frameCount || !item.frameMs) return
          const data = (await publicAssets.download(item)).get('sheet.webp')
          if (!data || inspectActionSheet(data, item.frameWidth, item.frameHeight) !== item.frameCount) return
          return { roleId: selected.id, imageUrl: 'data:image/webp;base64,' + data.toString('base64'),
            frameWidth: item.frameWidth, frameHeight: item.frameHeight,
            frameCount: item.frameCount, frameMs: item.frameMs, official: true }
        } catch { return undefined }
      }
      if (ref?.manifestPath && token) return official.load({ ...ref, manifestPath: ref.manifestPath }, selected.id, token, officialScope.signal)
    }
    void load().then((visual) => {
      if (visual && visible()) pet.webContents.send('pet:local-action', visual)
    })
  }

  function placePet(position: Point) {
    const bounds = { ...pet.getBounds(), ...position }
    const area = screen.getDisplayMatching(bounds).workArea
    const point = fit(bounds, area)
    pet.setPosition(point.x, point.y)
  }

  function placeBubble() {
    const bounds = pet.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const toast = bubble.getBounds()
    const above = bounds.y - toast.height - 4
    const point = fit({
      ...toast,
      x: Math.round(bounds.x + (bounds.width - toast.width) / 2),
      y: above >= area.y ? above : bounds.y + bounds.height + 4,
    }, area)
    bubble.setPosition(point.x, point.y)
  }

  function showDesktopToast(message: string, variant: 'success' | 'warning' | 'danger') {
    if (quitting || pet.isDestroyed()) return
    const area = screen.getDisplayMatching(pet.getBounds()).workArea
    if (!desktopToast) {
      const window = new BrowserWindow({
        ...windowOptions, width: Math.min(346, area.width), height: Math.min(160, area.height),
        title: '醒酒器桌宠提示', focusable: false,
      })
      configureMacOverlay(window, 1)
      window.setIgnoreMouseEvents(true)
      window.webContents.on('will-navigate', event => event.preventDefault())
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      const ready = window.loadFile(join(root, 'ui', 'feedback-window.html'))
      const entry = desktopToast = { window, ready }
      window.once('closed', () => {
        if (desktopToast !== entry) return
        clearTimeout(desktopToast.timer)
        desktopToast = undefined
      })
      window.webContents.once('render-process-gone', () => { if (!window.isDestroyed()) window.destroy() })
    }
    const entry = desktopToast
    void entry.ready.then(() => {
      if (quitting || desktopToast !== entry || entry.window.isDestroyed()) return
      const window = entry.window
      const { width, height } = window.getBounds()
      const point = fit({ x: area.x + Math.round((area.width - width) / 2), y: area.y + area.height - height, width, height }, area)
      window.setPosition(point.x, point.y)
      window.webContents.send('pet:desktop-toast', message, variant)
      if (!window.isVisible()) window.showInactive()
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => window.destroy(), 3000)
    }).catch(() => { if (!entry.window.isDestroyed()) entry.window.destroy() })
  }

  function showIncomingAction() {
    if (!petCanShowIncomingActions || pet.isDestroyed() || !pet.isVisible() || drag || pet.webContents.isLoadingMainFrame()) return
    const heartId = receivedHearts.next()
    const confirmationId = !heartId && !typing ? receivedConfirmations.next() : undefined
    if (!heartId && !confirmationId && (typing || !textNudge.ready())) return
    const attempt = ++incomingAttempt
    const timer = setTimeout(() => {
      if (incomingAction?.attempt !== attempt) return
      const { started } = incomingAction
      incomingAction = undefined
      if (!started && confirmationId) {
        receivedConfirmations.remove(confirmationId)
        recordChatAction(confirmationId)
      }
      if (started) showNext()
    }, 1_600)
    incomingAction = { attempt, heartId, confirmationId, timer, started: false }
    if (heartId) pet.webContents.send('pet:incoming-heart', attempt, heartId)
    else if (confirmationId) pet.webContents.send('pet:incoming-confirmation', attempt, confirmationId)
    else pet.webContents.send('pet:incoming-text', attempt)
  }

  function showNext() {
    if (quitting || incomingAction) return
    // 气泡可以继续停留。角色空出后由渲染层确认并播放下一条消息动作。
    if (!bubbleLoaded || active) { showIncomingAction(); return }
    const now = Date.now()
    for (let i = queue.length - 1; i >= 0; i--) {
      if ((queue[i].expiresAt ?? Infinity) <= now) queue.splice(i, 1)
    }
    // 隐藏时保留未过期的快捷提醒，同时不挡住本地定时提醒。
    const next = queue.findIndex((item) => !item.fromChat || pet.isVisible())
    if (next < 0) {
      if (pet.isVisible() && !drag) {
        if (queuedLocalAction) {
          const action = queuedLocalAction
          queuedLocalAction = undefined
          pet.webContents.send('pet:local-action', action)
        } else showIncomingAction()
      }
      return
    }
    active = queue.splice(next, 1)[0]
    placeBubble()
    bubble.webContents.send('pet:reminder', active.reminder, active.confirmConversation ? active.reminder.id : undefined)
    bubble.showInactive()
    bubble.moveTop() // 保持弹窗在桌宠和聊天窗口上方，不抢键盘焦点。
    if (active.fromChat) recordChatAction(active.reminder.id)
    if (drag?.moved) drag.notice = active
    else playNoticeMotion(active)

    if (active.key) {
      const earliestDay = Date.now() - 7 * 24 * 60 * 60 * 1000
      // 按日期清理，避免高频提醒把仍处于补弹窗口内的已展示记录挤掉。
      state.shown = state.shown.filter((key) => {
        if (key.startsWith('once/')) return Date.parse(key.slice(-24)) >= earliestDay
        const [year, month, day] = key.split('/')[0].split('-').map(Number)
        return new Date(year, month - 1, day).getTime() >= earliestDay
      })
      state.shown.push(active.key)
      save()
    }
    dismissTimer = setTimeout(dismiss, active.fromChat ? 10_000 : 30_000)
  }

  function dismiss() {
    clearTimeout(dismissTimer)
    if (!active) return
    active = undefined
    bubble.hide()
    showNext()
  }

  bubble.webContents.once('did-finish-load', () => {
    bubbleLoaded = true
    showNext()
  })
  void bubble.loadFile(join(root, 'ui', 'bubble.html'))
  ipcMain.on('pet:dismiss', (event) => {
    if (event.sender === bubble.webContents && event.senderFrame === bubble.webContents.mainFrame) dismiss()
  })
  ipcMain.handle('pet:bubble-confirm', async (event, id: unknown) => {
    const notice = active
    if (!fromWindow(event, bubble) || !notice?.confirmConversation || notice.reminder.id !== id || !isChatMessageId(id)) return invalidChatRequest
    const result = await chat.confirmReminder(id, notice.confirmConversation)
    if (result.ok) {
      if (chatWindow?.isVisible()) chatWindow.webContents.send('pet:chat-confirmations', [result.data])
      if (active === notice) dismiss()
    }
    return result
  })
  ipcMain.on('pet:bubble-height', (event, height: unknown) => {
    if (event.sender !== bubble.webContents || event.senderFrame !== bubble.webContents.mainFrame ||
      typeof height !== 'number' || !Number.isInteger(height)) return
    const bounds = bubble.getBounds()
    const nextHeight = Math.max(BUBBLE_MIN_HEIGHT, Math.min(260, height))
    if (nextHeight === bounds.height) return
    bubble.setSize(bounds.width, nextHeight)
    placeBubble()
  })

  function placeChat(window: BrowserWindow) {
    const bounds = pet.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const chatBounds = window.getBounds()
    const left = bounds.x - chatBounds.width - 8
    const x = left >= area.x ? left : bounds.x + bounds.width + 8
    const point = fit({ ...chatBounds, x, y: bounds.y + bounds.height - chatBounds.height }, area)
    window.setPosition(point.x, point.y)
  }

  function openChat(mode: ChatMode = 'directory') {
    if (quitting) return
    if (!session.getAccount()) { openAccount(); return }
    chatMode = mode
    if (chatWindow) {
      if (chatWindow.isVisible()) chatWindow.focus()
      if (!chatWindow.webContents.isLoadingMainFrame()) {
        chatWindow.webContents.send('pet:chat-mode', mode)
        chatMode = undefined
      }
      return
    }
    const area = screen.getDisplayMatching(pet.getBounds()).workArea
    const window = new BrowserWindow({
      ...windowOptions,
      width: Math.min(424, area.width),
      height: Math.min(536, area.height),
      // 让 CSS 圆角外露出桌面，避免 Windows 仍显示矩形窗口底色。
      transparent: true,
      hasShadow: false,
      backgroundColor: '#00000000',
    })
    chatWindow = window
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => {
      window.show()
      chat.refresh(10_000)
    })
    window.webContents.once('did-finish-load', () => {
      if (chatWindow !== window) return
      window.webContents.send('pet:chat-mode', chatMode ?? 'directory')
      chatMode = undefined
    })
    window.on('closed', () => {
      if (chatWindow === window) { chatWindow = undefined; chatMode = undefined }
    })
    void window.loadFile(join(root, 'ui', 'chat.html')).catch(() => window.destroy())
  }

  function fromWindow(event: IpcMainEvent | IpcMainInvokeEvent, window?: BrowserWindow) {
    return Boolean(window && !window.isDestroyed() && event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame)
  }

  function canPlayIdleAction() {
    return !quitting && !active && !drag && !typing && !queuedLocalAction &&
      !incomingAction && !pet.isDestroyed() && pet.isVisible()
  }

  ipcMain.on('pet:incoming-action-result', (event, attempt: unknown, started: unknown) => {
    const action = incomingAction
    if (!fromWindow(event, pet) || !action || action.attempt !== attempt || action.started || typeof started !== 'boolean') return
    if (!started) {
      clearTimeout(action.timer)
      incomingAction = undefined
      if (action.confirmationId) {
        receivedConfirmations.remove(action.confirmationId)
        recordChatAction(action.confirmationId)
      }
      return
    }
    action.started = true
    if (action.heartId) {
      receivedHearts.remove(action.heartId)
      recordChatAction(action.heartId)
    } else if (action.confirmationId) {
      receivedConfirmations.remove(action.confirmationId)
      recordChatAction(action.confirmationId)
    } else textNudge.started()
  })
  ipcMain.on('pet:incoming-action-ready', (event) => {
    if (fromWindow(event, pet)) showNext()
  })

  type RoleExtraChoice = { name: string; localId?: string; publicId?: string }
  async function roleExtraChoices(selected: RoleVisual) {
    const choices = new Map<string, RoleExtraChoice>()
    if (!session.getAccount()) return choices
    const { entries, available } = await randomPublicActions.choices(randomScope(selected))
    for (const {id,name} of entries) choices.set('public:' + id, {name, publicId:id})
    for (const item of randomLocalActions) {
      const publicId = item.publicAssetId
      if (item.roleId !== selected.id || publicId && available && !available.has(publicId)) continue
      const key = publicId ? 'public:' + publicId : item.id
      // Share one entry even if it was also cached by explicit import.
      choices.set(key, {name:item.name,localId:item.id,publicId})
    }
    return choices
  }

  async function loadRoleExtraChoice(selected: RoleVisual, choice: RoleExtraChoice) {
    return (choice.localId ? await actions.load(selected.id, choice.localId).catch(() => undefined) : undefined) ??
      (choice.publicId ? await randomPublicActions.load(randomScope(selected),choice.publicId).catch(() => undefined) : undefined)
  }

  ipcMain.handle('pet:idle-action-ids', async (event, roleId: unknown) => {
    if (!fromWindow(event, pet) || roleId !== role.id || !canPlayIdleAction()) return
    const selected = role, owner = session.getAccount()?.id
    const choices = await roleExtraChoices(selected)
    if (selected === role && owner === session.getAccount()?.id && canPlayIdleAction()) return [...choices.keys()]
  })

  ipcMain.handle('pet:idle-action', async (event, roleId: unknown, id: unknown) => {
    if (!fromWindow(event, pet) || roleId !== role.id || typeof id !== 'string' || !canPlayIdleAction()) return
    const selected = role, owner = session.getAccount()?.id
    const valid = () => selected === role && owner === session.getAccount()?.id && canPlayIdleAction()
    const choice = (await roleExtraChoices(selected)).get(id)
    if (!valid() || !choice) return
    const visual = await loadRoleExtraChoice(selected, choice)
    if (valid()) return visual
  })

  ipcMain.on('pet:role-checked', (event, requestId: unknown, ok: unknown) => {
    if (fromWindow(event, pet) && roleCheck && roleCheck.id === requestId) roleCheck.finish(ok === true)
  })
  ipcMain.handle('pet:roles-skill-download', (event) => {
    if (!fromWindow(event, rolePicker)) throw new Error('无效的角色 Skill 下载请求')
    return shell.openExternal('https://github.com/giovan110109-blip/generate-giovan-pet/raw/refs/heads/main/generate-giovan-pet.zip')
  })
  ipcMain.on('pet:roles-close', (event) => { if (fromWindow(event, rolePicker)) rolePicker?.close() })
  ipcMain.handle('pet:roles-list', (event) =>
    fromWindow(event, rolePicker) ? roles.list(session.getAccount(), rolePainted ? role.id : '') : [])
  ipcMain.handle('pet:roles-remove-local', (event, id: unknown) => {
    const account = session.getAccount()
    if (quitting || !fromWindow(event, rolePicker) || !account || !session.getToken() || typeof id !== 'string')
      throw new Error('请重新登录并打开角色选择。')
    if (roleOperation || roleCheck || roleReferenceBusy || aiStudioBusy || aiStudioSaving)
      throw new Error('请等当前角色操作完成再试。')
    if (actionsTarget?.id === id) throw new Error('请关闭该角色的动作库后再移除。')
    return roles.removeLocal(id,[role.id,roles.current(account).id])
  })
  ipcMain.handle('pet:roles-preview', (event, id: unknown) => {
    if (!fromWindow(event, rolePicker) || typeof id !== 'string') throw new Error('无效的角色预览请求')
    return roles.candidate(id)
  })
  ipcMain.handle('pet:roles-select', async (event, id: unknown) => {
    if (!fromWindow(event, rolePicker) || typeof id !== 'string' || roleOperation) throw new Error('暂时不能切换角色')
    const account = session.getAccount()
    roleOperation = true
    try {
      const visual = roles.candidate(id)
      const epoch = ++roleEpoch
      if (!await showRole(visual, epoch, false)) throw new Error('角色未能切换，请重试')
      if (epoch !== roleEpoch || session.getAccount()?.id !== account?.id) return
      try { roles.select(id, account, visual) }
      catch { throw new Error('角色已切换，但未能保存下次启动的选择') }
      const token = session.getToken()
      if (token && !await official.reportRole(token, visual.id, officialScope.signal, 'selection') &&
          epoch === roleEpoch && token === session.getToken()) {
        throw new Error('本机角色已切换，但好友看到的角色未更新，请联网后重试')
      }
    } finally { roleOperation = false }
  })
  async function cachePublicRole(entry: Awaited<ReturnType<typeof publicAssets.manifest>>, justPublished = false) {
    if (!entry.manifest || (entry.manifest as Partial<RoleVisual>).id !== entry.roleId) throw new Error('角色配置不匹配')
    return roles.installPublic(entry.manifest,
      await publicAssets.download(entry, roles.readCachedPublicFiles(entry.roleId, entry.id)), verifyRoleVisual, { id:entry.id, version:entry.version, downloaded:!justPublished })
  }
  ipcMain.handle('pet:roles-cloud-list', async (event, before: unknown) => {
    if (!fromWindow(event, rolePicker) || (before !== undefined && typeof before !== 'string')) throw new Error('无效的公开角色请求')
    const page = await publicAssets.list('role', before)
    return { ...page, items: page.items.map(item => ({ ...item, cacheState: roles.publicStatus(item.roleId,item) })) }
  })
  ipcMain.handle('pet:roles-cloud-thumbnail', (event, id: unknown) => {
    if (!fromWindow(event, rolePicker) || typeof id !== 'string') throw new Error('无效的缩略图请求')
    return publicAssets.roleThumbnail(id)
  })

  async function withAiCanvas<T>(work: (run: (code: string) => Promise<unknown>) => Promise<T>): Promise<T> {
    const worker = new BrowserWindow({
      show: false, skipTaskbar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    })
    worker.webContents.on('will-navigate', (navigation) => navigation.preventDefault())
    worker.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('生成参考图超时，请重试。')), 8_000)
      })
      const page = 'data:text/html;charset=utf-8,' + encodeURIComponent(
        '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:">')
      return await Promise.race([deadline, (async () => {
        await worker.loadURL(page)
        return work((code) => worker.webContents.executeJavaScript(code))
      })()])
    } finally {
      clearTimeout(timer)
      if (!worker.isDestroyed()) worker.destroy()
    }
  }

  function renderRoleReferencePng(frame: ReturnType<typeof roleReferenceFrame>, bytes: Buffer) {
    return withAiCanvas((run) => encodeRoleReference(frame, bytes, run))
  }

  function studioContext(event: IpcMainInvokeEvent) {
    const window = aiStudioWindow, account = session.getAccount(), token = session.getToken()
    if (!window || !account || !token || !fromWindow(event, window) || quitting) throw new Error('请重新登录后打开 AI 创作。')
    return { window, account, authorized: () => !quitting && window === aiStudioWindow &&
      fromWindow(event, window) && session.getToken() === token }
  }
  type WindowConfirmation = {
    title: string; message: string; detail?: string; confirmLabel: string; destructive?: boolean
  }
  function requestConfirmation(owner: BrowserWindow, channel: string, details: WindowConfirmation, signal?: AbortSignal) {
    if (owner.isDestroyed() || signal?.aborted || quitting) return Promise.resolve(false)
    if (confirmations.has(owner)) throw new Error('请先处理当前确认。')
    return new Promise<boolean>((resolve) => {
      const id = crypto.randomUUID()
      const cancel = () => finish(false)
      const finish = (accepted: boolean) => {
        if (confirmations.get(owner)?.id !== id) return
        confirmations.delete(owner)
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        if (!owner.isDestroyed() && !owner.webContents.isDestroyed()) {
          try { owner.webContents.send(channel + '-dismiss', id) } catch { /* window closed */ }
        }
        resolve(accepted && !signal?.aborted)
      }
      const timer = setTimeout(cancel, 120_000)
      confirmations.set(owner, { channel, id, finish })
      signal?.addEventListener('abort', cancel, { once: true })
      try { owner.webContents.send(channel, { id, ...details }) }
      catch { finish(false) }
    })
  }
  function confirmInStudio(owner: BrowserWindow, details: WindowConfirmation, signal?: AbortSignal) {
    return owner === aiStudioWindow
      ? requestConfirmation(owner, 'pet:ai-studio-confirmation', details, signal) : Promise.resolve(false)
  }
  function listenForConfirmation(channel: string, getOwner: () => BrowserWindow | undefined) {
    ipcMain.on(channel + '-reply', (event, id: unknown, accepted: unknown) => {
      const owner = getOwner()
      if (!owner || !fromWindow(event, owner)) return
      const pending = confirmations.get(owner)
      if (!pending || pending.id !== id || pending.channel !== channel) return
      pending.finish(accepted === true && !quitting && Boolean(session.getToken()))
    })
  }
  listenForConfirmation('pet:ai-studio-confirmation', () => aiStudioWindow)
  listenForConfirmation('pet:roles-public-confirmation', () => rolePicker)
  function studioProviderFile(id: string) {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('账号无效。')
    return join(dataDir, 'ai-provider-' + id + '.json')
  }
  function studioCanEncrypt() {
    return safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  }
  function studioReadProvider(id: string): AiProvider | undefined {
    try {
      const file = JSON.parse(readFileSync(studioProviderFile(id), 'utf8'))
      if (!studioCanEncrypt() || typeof file.encryptedKey !== 'string' || file.encryptedKey.length > 4096) return
      return readAiProvider(file, safeStorage.decryptString(Buffer.from(file.encryptedKey,'base64')))
    } catch { return undefined }
  }
  ipcMain.handle('pet:ai-studio-settings', (event) => {
    const {account} = studioContext(event)
    const provider = studioReadProvider(account.id)
    return provider ? {base:provider.base, model:provider.model, hasKey:true} : {base:'',model:'',hasKey:false}
  })
  ipcMain.handle('pet:ai-studio-settings-save', async (event, value: unknown) => {
    const {account, window, authorized} = studioContext(event)
    if (aiStudioBusy) throw new Error('请等当前请求结束。')
    const old = studioReadProvider(account.id)
    const v = value as Partial<AiProvider> | null
    const key = v?.key === '' && old?.base === v.base?.trim().replace(/\/+$/,'') ? old?.key : v?.key
    const next = readAiProvider(v,key)
    if (!studioCanEncrypt()) throw new Error('系统安全存储不可用，未保存 Key。')
    if (next.base !== old?.base) {
      const accepted = await confirmInStudio(window, {title:'确认 AI 服务地址',
        message:'保存后，桌宠会用此 API Key 连接下列服务。', detail:next.base, confirmLabel:'保存配置'})
      if (!accepted || !authorized() || aiStudioBusy) return false
    }
    const path = studioProviderFile(account.id), tmp = path + '-' + crypto.randomUUID()
    try {
      writeFileSync(tmp, JSON.stringify({base:next.base,model:next.model,encryptedKey:safeStorage.encryptString(next.key).toString('base64')}),
        {flag:'wx', mode:0o600})
      renameSync(tmp,path)
    } catch { throw new Error('AI 设置未能保存。') }
    finally { try { rmSync(tmp,{force:true}) } catch { /* preserve original error */ } }
    return true
  })
  ipcMain.handle('pet:ai-studio-settings-clear', async (event) => {
    const {account, window, authorized} = studioContext(event)
    if (aiStudioBusy || aiStudioSaving) throw new Error('请等当前请求结束。')
    const accepted = await confirmInStudio(window, {title:'清除 AI 设置',
      message:'移除当前账号在这台电脑上保存的地址、模型和 API Key？已导入的动作不受影响。',
      confirmLabel:'清除设置', destructive:true})
    if (!accepted || !authorized() || aiStudioBusy || aiStudioSaving) return false
    try { rmSync(studioProviderFile(account.id),{force:true}) } catch { throw new Error('未能清除 AI 设置。') }
    return true
  })
  async function studioRun<T>(ms: number, work: (signal: AbortSignal) => Promise<T>) {
    if (aiStudioBusy || aiStudioSaving || (aiStudioWindow && confirmations.has(aiStudioWindow))) throw new Error('另一个创作操作正在进行。')
    const controller = new AbortController()
    aiStudioBusy = controller
    const timeout = setTimeout(() => controller.abort(), ms)
    try { return await work(controller.signal) }
    finally { clearTimeout(timeout); if (aiStudioBusy === controller) aiStudioBusy = undefined }
  }
  ipcMain.handle('pet:ai-studio-models', (event, value: unknown) => {
    const {account, window, authorized} = studioContext(event)
    const v = value as Partial<AiProvider> | null
    const old = studioReadProvider(account.id)
    const key = v?.key === '' && typeof v.base === 'string' && old?.base === v.base.trim().replace(/\/+$/,'') ? old?.key : v?.key
    const connection = readAiConnection(v?.base, key)
    return (async () => {
      if (connection.base !== old?.base || connection.key !== old?.key) {
        const accepted = await confirmInStudio(window, {title:'获取模型列表',
          message:'向下列服务发送 API Key 以读取模型列表？', detail:connection.base, confirmLabel:'获取模型'})
        if (!accepted || !authorized()) return null
      }
      return studioRun(15_000, async (signal) => {
        const models = await listAiModels(connection, signal, undefined, app.isPackaged ? undefined
          : details => console.info('[AI 创作][GET /models] 响应', JSON.stringify(details)))
        return authorized() ? models : null
      })
    })()
  })
  ipcMain.handle('pet:ai-studio-test', (event) => {
    const {account, authorized} = studioContext(event)
    const provider = studioReadProvider(account.id)
    if (!provider) throw new Error('请先保存 AI 服务设置。')
    return studioRun(15_000, async (signal) => {
      await callImageProvider(provider,signal)
      return authorized()
    })
  })
  ipcMain.handle('pet:ai-studio-cancel', (event) => { studioContext(event); aiStudioBusy?.abort() })
  ipcMain.handle('pet:ai-studio-generate', (event, id: unknown, value: unknown) => {
    const {window, account, authorized} = studioContext(event)
    if (typeof id !== 'string' || !roles.list(account, role.id).some(item=>item.id===id))
      throw new Error('角色不可用，请重新选择。')
    const provider = studioReadProvider(account.id)
    if (!provider) throw new Error('请先在 AI 设置里保存服务地址、模型和 Key。')
    const spec = readAiRequest(value), visual = roles.candidate(id), frame = roleReferenceFrame(visual)
    return studioRun(240_000, async (signal) => {
      const accepted = await confirmInStudio(window, {title:'确认调用 AI 服务',
        message:'把「'+visual.displayName+'」的待机参考图和动作描述发送给图片服务？',
        detail:provider.base + '\n模型：' + provider.model + '\n本次生成可能计费，不会自动重试或公开。',
        confirmLabel:'发送并生成'}, signal)
      if (!accepted || !authorized() || signal.aborted) return
      const src = await localRoleReferenceSheet(root,visual,frame)
      const ref = await renderRoleReferencePng(frame,src)
      if (!authorized() || signal.aborted) return
      const png = await callImageProvider(provider,signal,ref,spec)
      if (!png || !authorized() || signal.aborted) return
      const bytes = await withAiCanvas(run=>packAiSheet(png,frame.width,frame.height,spec.frames,run))
      if (!authorized() || signal.aborted) return
      if (inspectActionSheet(bytes,frame.width,frame.height) !== spec.frames) throw new Error('生成帧数与所选设置不符。')
      const draft = {id:crypto.randomUUID(),roleId:id,frameWidth:frame.width,frameHeight:frame.height,spec,bytes}
      aiStudioDraft = draft
      return {id:draft.id,roleId:id,width:frame.width,height:frame.height,frames:spec.frames,frameMs:spec.frameMs,
        imageUrl:'data:image/webp;base64,'+bytes.toString('base64')}
    })
  })
  ipcMain.handle('pet:ai-character-pick', async (event) => {
    const {window, authorized} = studioContext(event)
    if (aiStudioBusy || aiStudioSaving || confirmations.has(window)) throw new Error('另一个创作操作正在进行。')
    aiStudioSaving = true
    try {
      const picked = await dialog.showOpenDialog(window, {title:'选择角色参考图',
        properties:['openFile'], filters:[{name:'PNG、JPG 或 WebP 图片',extensions:['png','jpg','jpeg','webp']}]})
      const file = picked.filePaths[0]
      if (picked.canceled || !file || !authorized()) return
      const {bytes,mime} = await readProfileAvatar(file)
      const clean = await withAiCanvas(run=>prepareCharacterPng(bytes,mime,false,run))
      if (!authorized()) return
      const id = crypto.randomUUID()
      aiCharacterReference = {id,bytes:clean}
      return {id,imageUrl:'data:image/png;base64,'+clean.toString('base64')}
    } finally { aiStudioSaving = false }
  })
  ipcMain.handle('pet:ai-character-generate', (event, value: unknown, referenceId: unknown) => {
    const {window, account, authorized} = studioContext(event)
    const provider = studioReadProvider(account.id)
    if (!provider) throw new Error('请先保存 AI 服务地址、图片模型和 API Key。')
    const spec = readCharacterRequest(value)
    const reference = spec.useReference ? aiCharacterReference : undefined
    if (spec.useReference && (!reference || reference.id !== referenceId)) throw new Error('请重新选择角色参考图。')
    return studioRun(240_000, async (signal) => {
      const accepted = await confirmInStudio(window,{title:'生成角色候选',
        message:reference ? '把参考图和角色描述发送给下列图片服务？' : '把角色描述发送给下列图片服务？',
        detail:provider.base+'\n模型：'+provider.model+'\n本次只生成一个候选，可能计费，不会自动重试或公开。',
        confirmLabel:'发送并生成'},signal)
      if (!accepted || !authorized() || signal.aborted) return
      const raw = await generateAiCharacter(provider,signal,spec,reference?.bytes)
      if (!authorized() || signal.aborted) return
      const bytes = await withAiCanvas(run=>prepareCharacterPng(raw,'image/png',true,run))
      if (!authorized() || signal.aborted) return
      const id = crypto.randomUUID()
      aiCharacterCandidates.set(id,{name:spec.name,bytes})
      while (aiCharacterCandidates.size>3) aiCharacterCandidates.delete(aiCharacterCandidates.keys().next().value!)
      return {id,name:spec.name,imageUrl:'data:image/png;base64,'+bytes.toString('base64')}
    })
  })
  ipcMain.handle('pet:ai-character-export', async (event, id: unknown) => {
    const {window, authorized} = studioContext(event)
    const candidate = typeof id==='string' ? aiCharacterCandidates.get(id) : undefined
    if (aiStudioBusy || aiStudioSaving || confirmations.has(window) || !candidate) throw new Error('未选定有效候选，或另一个操作正在进行。')
    aiStudioSaving = true
    try {
      const name = candidate.name.replace(/[<>:"/\\|?*]/g,'_').replace(/[. ]+$/,'') || '桌宠定稿'
      const picked = await dialog.showSaveDialog(window,{title:'保存角色定稿',defaultPath:name+'-定稿.png',filters:[{name:'透明 PNG',extensions:['png']}]})
      if (picked.canceled || !picked.filePath || !authorized()) return false
      const tmp = join(dirname(picked.filePath),'.pet-character-'+crypto.randomUUID())
      try { writeFileSync(tmp,candidate.bytes,{flag:'wx',mode:0o600});renameSync(tmp,picked.filePath) }
      catch { throw new Error('未能保存定稿，请换个位置重试。') }
      finally { try { rmSync(tmp,{force:true}) } catch { /* preserve original error */ } }
      return true
    } finally { aiStudioSaving = false }
  })
  ipcMain.handle('pet:ai-character-load-final', async (event, input: unknown) => {
    const {window, authorized} = studioContext(event)
    const name = readCharacterRequest({name:input,description:'已有定稿',useReference:false}).name
    if (aiStudioBusy || aiStudioSaving || confirmations.has(window)) throw new Error('另一个创作操作正在进行。')
    aiStudioSaving = true
    try {
      const picked=await dialog.showOpenDialog(window,{title:'打开已保存的角色定稿',properties:['openFile'],
        filters:[{name:'透明 PNG',extensions:['png']}]})
      if(picked.canceled || !picked.filePaths[0] || !authorized()) return
      const {bytes,mime}=await readProfileAvatar(picked.filePaths[0])
      if(mime!=='image/png') throw new Error('请选择透明 PNG 定稿。')
      const clean=await withAiCanvas(run=>prepareCharacterPng(bytes,mime,true,run,true))
      if(!authorized()) return
      const id=crypto.randomUUID()
      aiCharacterCandidates.set(id,{name,bytes:clean})
      while(aiCharacterCandidates.size>3) aiCharacterCandidates.delete(aiCharacterCandidates.keys().next().value!)
      return {id,name,imageUrl:'data:image/png;base64,'+clean.toString('base64')}
    } finally { aiStudioSaving=false }
  })
  ipcMain.handle('pet:ai-role-batch-run', (event, id: unknown, jobId: unknown, key: unknown) => {
    const {window, account, authorized} = studioContext(event)
    const candidate = typeof id === 'string' ? aiCharacterCandidates.get(id) : undefined
    if (!candidate || typeof id !== 'string') throw new Error('请重新选择角色定稿。')
    const provider = studioReadProvider(account.id)
    if (!provider) throw new Error('请先保存 AI 服务地址、图片模型和 API Key。')
    const current = aiRoleBatch?.candidateId === id ? aiRoleBatch : undefined
    if ((jobId !== undefined && current?.id !== jobId) || (key !== undefined && (typeof key !== 'string' || !current?.has(key))))
      throw new Error('角色批量任务已失效，请重新选择。')
    const batch = current ?? new AiRoleBatch(id, candidate.name, candidate.bytes, readRoleBatchSpecs(
      JSON.parse(readFileSync(join(root,'assets','roles','jingjing','pet.json'),'utf8'))))
    if (batch.imported) throw new Error('这套角色已经导入。')
    const keys = typeof key === 'string' ? [key] : batch.remaining()
    if (!keys.length) return batch.snapshot()
    const label = typeof key === 'string' ? batch.specs.find(item=>item.key===key)!.label : ''
    return studioRun(80 * 60_000, async (signal) => {
      const accepted = await confirmInStudio(window,{title:label ? '重做「'+label+'」' : '确认批量生成角色动作',
        message:'把「'+batch.name+'」的透明定稿发送给图片服务，'+(label ? '重做 1 个动作？' : '生成 '+keys.length+' 个动作？'),
        detail:provider.base+'\n模型：'+provider.model+'\n最多 '+keys.length+' 次图片请求，可能按次计费。取消或失败时保留已完成动作，不自动重试或公开。'+
          (aiRoleBatch && aiRoleBatch !== batch && !aiRoleBatch.imported ? '\n开始新角色会清除上一套未导入进度。' : ''),
        confirmLabel:label?'确认重做':'确认生成'},signal)
      if (!accepted || !authorized() || signal.aborted) return
      aiRoleBatch = batch
      const notify = () => { if (authorized()) window.webContents.send('pet:ai-role-batch-progress',batch.snapshot()) }
      notify()
      return batch.run(keys,signal,async ({job}) => {
        if (!authorized()) throw new Error('当前账号已变化。')
        const perAction = AbortSignal.any([signal,AbortSignal.timeout(240_000)])
        const png=await callImageProvider(provider,perAction,batch.reference,job,undefined,true)
        if(!png || !authorized()) throw new Error('没有收到该动作图片。')
        perAction.throwIfAborted()
        return withAiCanvas(run=>packAiSheet(png,ROLE_FRAME_WIDTH,ROLE_FRAME_HEIGHT,job.frames,run,true))
      },notify)
    })
  })
  ipcMain.handle('pet:ai-role-batch-preview', (event, jobId:unknown, key:unknown) => {
    studioContext(event)
    if (aiRoleBatch?.id !== jobId || typeof key !== 'string') return
    return aiRoleBatch?.preview(key)
  })
  ipcMain.handle('pet:ai-role-batch-import', async (event, jobId:unknown) => {
    const {window, authorized} = studioContext(event)
    const batch = aiRoleBatch
    if (!batch || batch.id!==jobId || batch.remaining().length || batch.imported || aiStudioBusy || aiStudioSaving || roleOperation)
      throw new Error('18 个动作都验证通过后才能导入。')
    aiStudioSaving = true
    roleOperation = true
    let tmp: string | undefined
    try {
      const accepted = await confirmInStudio(window,{title:'导入到本机角色库',
        message:'将「'+batch.name+'」和 18 个动作导入本机？',
        detail:'不会上传、公开或替换你正在使用的角色。',confirmLabel:'确认导入'})
      if (!accepted || !authorized() || aiRoleBatch!==batch) return
      const pkg = await batch.makePackage(code=>{
        if (!authorized()) throw new Error('当前授权已失效。')
        return withAiCanvas(run=>run(code))
      })
      if (!authorized() || aiRoleBatch!==batch) return
      tmp = mkdtempSync(join(app.getPath('temp'),'pets-ai-role-'))
      writeFileSync(join(tmp,'pet.json'), JSON.stringify(pkg.manifest),{flag:'wx'})
      for(const [name,bytes] of pkg.parts) writeFileSync(join(tmp,name),bytes,{flag:'wx'})
      const id=await roles.importFolder(tmp, verifyRoleVisual, authorized)
      batch.imported=true
      if(rolePicker && !rolePicker.isDestroyed()) rolePicker.webContents.send('pet:role-current-changed')
      return {id, name: batch.name, state:batch.snapshot()}
    } finally {
      if(tmp) rmSync(tmp,{recursive:true,force:true})
      aiStudioSaving=false
      roleOperation=false
    }
  })
  async function studioFinish(event: IpcMainInvokeEvent, id: unknown, exporting: boolean) {
    const {window, account, authorized} = studioContext(event)
    const draft = aiStudioDraft
    if (aiStudioSaving || aiStudioBusy || !draft || draft.id !== id || !roles.list(account,role.id).some(item=>item.id===draft.roleId))
      throw new Error('动作预览已失效，或另一个操作正在进行。')
    const visual = roles.candidate(draft.roleId), reference = roleReferenceFrame(visual)
    if (reference.width !== draft.frameWidth || reference.height !== draft.frameHeight) throw new Error('角色尺寸已改变，请重新生成。')
    aiStudioSaving = true
    try {
      if (exporting) {
        const defaultPath = draft.spec.title.replace(/[<>:"/\|?*]/g,'_').replace(/[. ]+$/,'') || '桌宠动作'
        const result = await dialog.showSaveDialog(window, {title:'导出本机动作',defaultPath:defaultPath+'.webp',
          filters:[{name:'WebP 图集',extensions:['webp']}]})
        if (result.canceled || !result.filePath || !authorized() || aiStudioDraft !== draft) return false
        const tmp = join(dirname(result.filePath),'.pet-ai-export-'+crypto.randomUUID())
        try { writeFileSync(tmp,draft.bytes,{flag:'wx',mode:0o600}); renameSync(tmp,result.filePath) }
        catch { throw new Error('导出失败，请换个位置重试。') }
        finally { try { rmSync(tmp,{force:true}) } catch { /* preserve original error */ } }
      } else {
        const accepted = await confirmInStudio(window, {title:'确认导入本机动作',
          message:'把「'+draft.spec.title+'」保存到 '+visual.displayName+' 的动作库？',
          detail:'仅当前账号、当前电脑可见，不会公开。', confirmLabel:'导入本机'})
        if (!accepted || !authorized() || aiStudioDraft !== draft) return false
        await actions.saveGenerated({id:draft.roleId,frameWidth:draft.frameWidth,frameHeight:draft.frameHeight},
          draft.spec.title,draft.spec.frameMs,draft.bytes,account.id,authorized)
        if (aiStudioDraft === draft) aiStudioDraft = undefined
        await refreshActions()
      }
      return true
    } finally { aiStudioSaving = false }
  }
  ipcMain.handle('pet:ai-studio-export', (event,id: unknown) => studioFinish(event,id,true))
  ipcMain.handle('pet:ai-studio-import', (event,id: unknown) => studioFinish(event,id,false))

  let roleReferenceBusy = false
  async function downloadRoleReference(
    owner: BrowserWindow, source: { local: RoleVisual } | { publicId: string }, stillAuthorized: () => boolean,
  ) {
    if (roleReferenceBusy) throw new Error('暂时不能下载角色参考图。')
    if (!stillAuthorized()) return { canceled: true }
    roleReferenceBusy = true
    try {
      let visual: RoleVisual, frame: ReturnType<typeof roleReferenceFrame>, bytes: Buffer | undefined
      if ('local' in source) {
        visual = source.local
        frame = roleReferenceFrame(visual)
        bytes = await localRoleReferenceSheet(root, visual, frame)
      } else {
        const entry = await publicAssets.manifest(source.publicId, 'role')
        const reference = publicRoleReference(entry)
        visual = reference.role
        frame = reference.frame
        const asset = entry.files.find((file) => file.name === frame.sheet)
        if (!asset) throw new Error('找不到公开角色的待机图集。')
        // Reuse the verified download path, but fetch just the idle sheet. No cache/selection is changed.
        if (!stillAuthorized()) return { canceled: true }
        bytes = (await publicAssets.download({ ...entry, files: [asset] })).get(asset.name)
      }
      if (!bytes) throw new Error('找不到角色待机图集。')
      if (!stillAuthorized()) return { canceled: true }
      const png = await renderRoleReferencePng(frame, bytes)
      if (!stillAuthorized()) return { canceled: true }
      const dest = await dialog.showSaveDialog(owner, {
        title: '保存角色参考图', defaultPath: roleReferenceName(visual.displayName, frame),
        filters: [{ name: 'PNG 图片', extensions: ['png'] }],
      })
      if (dest.canceled || !dest.filePath || !stillAuthorized()) return { canceled: true }
      const staged = join(dirname(dest.filePath), '.pet-role-reference-' + crypto.randomUUID())
      try {
        writeFileSync(staged, png, { flag: 'wx', mode: 0o600 })
        renameSync(staged, dest.filePath)
      } catch { throw new Error('保存参考图失败，请换个位置重试。') }
      finally { try { rmSync(staged, { force: true }) } catch { /* preserve original save result */ } }
      return { canceled: false }
    } finally { roleReferenceBusy = false }
  }

  ipcMain.handle('pet:ai-studio-roles', (event) => {
    const account = session.getAccount()
    if (quitting || !account || !fromWindow(event, aiStudioWindow)) throw new Error('请重新打开 AI 创作。')
    const available = roles.list(account, role.id)
    const initialRoleId = available.some((item) => item.id === aiStudioInitialRole) ? aiStudioInitialRole : role.id
    return { initialRoleId, roles: available }
  })
  ipcMain.handle('pet:ai-studio-reference', async (event, id: unknown) => {
    const window = aiStudioWindow
    const account = session.getAccount()
    if (quitting || !account || !fromWindow(event, window) || typeof id !== 'string' ||
        !roles.list(account, role.id).some((item) => item.id === id)) throw new Error('角色不可用，请重新选择。')
    if (aiStudioReferenceBusy) throw new Error('正在读取参考图，请稍后重试。')
    aiStudioReferenceBusy = true
    try {
      const visual = roles.candidate(id)
      const frame = roleReferenceFrame(visual)
      const bytes = await localRoleReferenceSheet(root, visual, frame)
      const png = await renderRoleReferencePng(frame, bytes)
      if (quitting || window !== aiStudioWindow || !fromWindow(event, window) || account.id !== session.getAccount()?.id)
        throw new Error('账号或窗口已切换，请重试。')
      return { id, width: frame.width, height: frame.height, imageUrl: 'data:image/png;base64,' + png.toString('base64') }
    } finally { aiStudioReferenceBusy = false }
  })

  ipcMain.handle('pet:roles-reference-download', (event, source: unknown, id: unknown) => {
    const owner = rolePicker
    const accountId = session.getAccount()?.id
    if (!owner || !fromWindow(event, owner) || !accountId || typeof id !== 'string' ||
        (source !== 'local' && source !== 'public')) throw new Error('暂时不能下载角色参考图。')
    return downloadRoleReference(owner, source === 'local' ? { local: roles.candidate(id) } : { publicId: id },
      () => owner === rolePicker && fromWindow(event, owner) && accountId === session.getAccount()?.id)
  })

  ipcMain.handle('pet:roles-cloud-install', async (event, id: unknown) => {
    if (!fromWindow(event, rolePicker) || typeof id !== 'string' || roleOperation) throw new Error('暂时不能下载角色')
    roleOperation = true
    try {
      const entry = await publicAssets.manifest(id, 'role')
      if (roles.publicStatus(entry.roleId,entry) === 'offline') {
        try { roles.candidate(entry.roleId); return entry.roleId } catch { /* repair verified public cache from source */ }
      }
      return await cachePublicRole(entry)
    } finally { roleOperation = false }
  })
  ipcMain.handle('pet:roles-import', async (event) => {
    const owner = rolePicker
    if (!fromWindow(event, owner) || !owner || roleOperation) throw new Error('暂时不能导入角色')
    const token = session.getToken()
    if (!token) throw new Error('请先登录桌宠。导入后素材会向所有用户公开。')
    const report = (stage: 'validating' | 'publishing' | 'caching') => {
      if (owner === rolePicker && fromWindow(event, owner)) owner.webContents.send('pet:roles-import-progress', stage)
    }
    roleOperation = true
    try {
      const choice = await dialog.showOpenDialog(owner, { title: '选择要上传并公开的角色文件夹', properties: ['openDirectory'] })
      if (choice.canceled || !choice.filePaths[0]) return
      if (owner !== rolePicker || !fromWindow(event, owner) || session.getToken() !== token) return
      report('validating')
      const pkg = await roles.readForPublish(choice.filePaths[0], verifyRoleVisual)
      if (owner !== rolePicker || !fromWindow(event, owner) || session.getToken() !== token) return
      const accepted = await requestConfirmation(owner, 'pet:roles-public-confirmation', {
        title: '公开角色', message: '将「' + pkg.manifest.displayName + '」上传到公开角色库？',
        detail: '所有桌宠用户都可以查看和下载该角色。', confirmLabel: '公开角色',
      })
      if (!accepted || owner !== rolePicker || !fromWindow(event, owner) || session.getToken() !== token || quitting) return
      report('publishing')
      const metadata = { kind: 'role' as const, manifest: pkg.manifest }
      const entry = await publicAssets.publish(token, metadata, pkg.parts)
      report('caching')
      try { return await cachePublicRole(entry,true) }
      catch { return { publicCacheIncomplete: true } as const }
    } finally { roleOperation = false }
  })

  ipcMain.on('pet:actions-open', (event, id: unknown) => {
    if (fromWindow(event, rolePicker) && typeof id === 'string') openActionLibrary(id)
  })
  ipcMain.on('pet:actions-ai-preview', (event) => {
    if (actionsWindow && fromWindow(event, actionsWindow)) openAiStudioPreview(actionsWindow)
  })
  ipcMain.on('pet:actions-close', (event) => {
    if (fromWindow(event, actionsWindow)) actionsWindow?.close()
  })
  ipcMain.handle('pet:actions-role-list', (event) =>
    fromWindow(event, actionsWindow) ? roles.list(session.getAccount()) : [])
  ipcMain.handle('pet:actions-role', (event, id: unknown) => {
    if (!fromWindow(event, actionsWindow) || typeof id !== 'string') throw new Error('无效的角色请求')
    if (actionsTarget?.id !== id && actionCloudBusy) throw new Error('请等待当前操作完成')
    const target = actionsTarget?.id === id ? actionsTarget : roles.candidate(id)
    actionsTarget = target
    return { id: target.id, displayName: target.displayName, cellWidth: target.cellWidth, cellHeight: target.cellHeight,
      motions: target.motions, effects: target.effects }
  })
  ipcMain.handle('pet:actions-motion-asset', (event, roleId: unknown, motion: unknown) => {
    const target = actionsTarget
    if (!fromWindow(event, actionsWindow) || !target || roleId !== target.id || typeof motion !== 'string' ||
        !target.motions || !Object.hasOwn(target.motions, motion)) return
    return target.assetUrls?.[target.motions[motion].sheet]
  })
  ipcMain.handle('pet:actions-list', (event, id: unknown) =>
    fromWindow(event, actionsWindow) && actionsTarget && id === actionsTarget.id ? roleActionsList(actionsTarget.id) : [])
  function assemblyContext(event: IpcMainInvokeEvent, id: unknown) {
    const owner = session.getAccount()?.id, token = session.getToken(), target = actionsTarget
    if (!fromWindow(event, actionsWindow) || !owner || !token || !target || target.id !== id || quitting)
      throw new Error('账号或角色已变，请重新打开动作库')
    return { owner, token, target }
  }
  ipcMain.handle('pet:actions-reference-download', (event, id: unknown) => {
    const window = actionsWindow
    if (!window) throw new Error('暂时不能下载角色参考图。')
    const { owner, token, target } = assemblyContext(event, id)
    return downloadRoleReference(window, { local: target }, () =>
      !quitting && window === actionsWindow && fromWindow(event, window) && target === actionsTarget &&
      owner === session.getAccount()?.id && token === session.getToken())
  })
  ipcMain.handle('pet:actions-skill-download', (event, id: unknown) => {
    assemblyContext(event, id)
    return shell.openExternal('https://github.com/giovan110109-blip/generate-giovan-pet-action/raw/refs/heads/main/generate-giovan-pet-action.zip')
  })
  ipcMain.handle('pet:actions-assembly', async (event, id: unknown) => {
    const { owner, token, target } = assemblyContext(event, id)
    const key = roleAssemblyKey(target.id)
    const local = assemblies.read(owner, target.id)
    const preferences = key === 'local-custom' ? undefined : await chat.rolePreferences(key)
    if (token !== assemblyContext(event, id).token) throw new Error('账号已切换')
    return { local, preferences, active: role.id === target.id }
  })
  ipcMain.handle('pet:actions-reminder-names', async (event, id: unknown, raw: unknown) => {
    const { token, target } = assemblyContext(event, id)
    if (!Array.isArray(raw) || raw.length > 53 ||
        !raw.every((value) => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value))) {
      throw new Error('无效的动作编号')
    }
    const ids = [...new Set<string>(raw)]
    const result: ({ id: string; name: string; downloadable: boolean } | { id: string; unavailable: true })[] = []
    const allowed = () => {
      try { return assemblyContext(event, id).token === token && actionsTarget === target }
      catch { return false }
    }
    // Only read metadata, up to four in flight. Do not download or install sprites.
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, async () => {
      while (allowed() && ids.length) {
        const assetId = ids.shift()!
        try {
          const asset = await publicAssets.manifest(assetId, 'action')
          if (asset.roleId === target.id) {
            const downloadable = asset.frameWidth === (target.cellWidth ?? 192) &&
              asset.frameHeight === (target.cellHeight ?? 208) && Boolean(asset.frameCount && asset.frameMs)
            result.push({ id: assetId, name: asset.name, downloadable })
          } else {
            result.push({ id: assetId, unavailable: true })
          }
        } catch (error) {
          const status = (error as { status?: number })?.status
          if (status === 404 || status === 410) result.push({ id: assetId, unavailable: true })
          // Timeouts, rate limits and gateway failures remain unresolved so the view can retry.
        }
      }
    }))
    return allowed() ? result : []
  })
  ipcMain.handle('pet:actions-assembly-local', async (event, id: unknown, actionId: unknown, forTimer: unknown) => {
    const { owner, token, target } = assemblyContext(event, id)
    if (!localActionId(actionId) || !(forTimer === null || typeof forTimer === 'boolean')) throw new Error('装配参数无效')
    if (forTimer !== null) await loadRoleAction(target.id, actionId)
    if (token !== assemblyContext(event, id).token) throw new Error('账号已切换')
    const items = assemblies.set(owner, target.id, actionId, forTimer)
    void refreshActions()
    return items
  })
  ipcMain.handle('pet:actions-assembly-friends', async (event, id: unknown, raw: unknown, revision: unknown) => {
    const { token, target } = assemblyContext(event, id)
    const items = validateRolePreferenceItems(raw)
    const key = roleAssemblyKey(target.id)
    if (key === 'local-custom' || !items || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
      throw new Error('角色或提醒设置无效')
    const result = await chat.rolePreferences(key, { items, revision })
    if (token !== assemblyContext(event, id).token) throw new Error('账号已切换')
    return result
  })
  ipcMain.handle('pet:actions-try-out', async (event, id: unknown, actionId: unknown) => {
    const { token, target } = assemblyContext(event, id)
    const selected = role
    const visible = () => role === selected && role.id === target.id && rolePainted && !pet.isDestroyed() && pet.isVisible()
    if (!visible()) throw new Error('请先在桌面启用并显示这个角色')
    const ready = () => {
      if (token !== assemblyContext(event, id).token || !visible()) throw new Error('角色已切换或隐藏，未试播')
      if (active || incomingAction || drag || typing || queuedLocalAction) throw new Error('桌宠正忙，请稍后再试')
    }
    ready()
    if (typeof actionId === 'string' && STANDARD_REMINDER_IDS.has(actionId)) {
      const motion = actionId.slice('motion-'.length) as PetMotion
      if (selected.motions ? !Object.hasOwn(selected.motions, motion) : selected.id !== DEFAULT_ROLE.id)
        throw new Error('这个角色没有该动作素材')
      playMotion(motion, true)
      return
    }
    if (!localActionId(actionId)) throw new Error('这个提醒暂时没有可试播的动作素材')
    const visual = await loadRoleAction(target.id, actionId)
    ready()
    pet.webContents.send('pet:local-action', visual)
  })
  ipcMain.handle('pet:actions-pick', async (event, id: unknown) => {
    const target = actionsTarget
    if (!fromWindow(event, actionsWindow) || !actionsWindow || !target || id !== target.id) return
    const choice = await dialog.showOpenDialog(actionsWindow, {
      title: '选择横向 WebP 动作图集', properties: ['openFile'], filters: [{ name: 'WebP', extensions: ['webp'] }],
    })
    if (!choice.canceled && choice.filePaths[0] && fromWindow(event, actionsWindow)) {
      return actions.stage({ id: target.id, frameWidth: target.cellWidth ?? 192, frameHeight: target.cellHeight ?? 208 }, choice.filePaths[0])
    }
  })
  async function cachePublicAction(target: RoleVisual, entry: Awaited<ReturnType<typeof publicAssets.manifest>>, justPublished = false) {
    if (entry.roleId !== target.id && !(justPublished && entry.roleId === 'unbound' && roleAssemblyKey(target.id) === 'local-custom'))
      throw new Error('该动作未绑定到当前角色，请选择对应的角色。')
    if (entry.frameWidth !== (target.cellWidth ?? 192) || entry.frameHeight !== (target.cellHeight ?? 208) ||
        !entry.frameCount || !entry.frameMs) throw new Error('该动作帧尺寸与当前角色不兼容')
    const id = publicActionLocalId(entry.id)
    const found = (await actions.list(target.id)).find((action) => action.id === id)
    const buffers = new Map<string, Buffer>()
    if (found?.publicAssetId === entry.id && found.sourceRoleId === target.id) {
      const local = await loadRoleAction(target.id, id)
      if (local && (!entry.version || entry.version === found.cacheVersion)) return found
      if (local) buffers.set('sheet.webp', Buffer.from(local.imageUrl.slice('data:image/webp;base64,'.length),'base64'))
    }
    const data = await publicAssets.download(entry,buffers)
    const bytes = data.get('sheet.webp')!
    const alreadyHadLocal = Boolean(found)
    return actions.installPublic({
      id, roleId: target.id, name: entry.name, frameWidth: entry.frameWidth, frameHeight: entry.frameHeight,
      frameCount: entry.frameCount, frameMs: entry.frameMs, publicAssetId: entry.id, sourceRoleId: target.id,
      ...(entry.version ? { cacheVersion:entry.version } : {}), cacheBytes:bytes.length,
      ...(!justPublished && (!alreadyHadLocal || found?.cacheDownloaded) ? { cacheDownloaded:true as const } : {}),
    }, bytes)
  }
  ipcMain.handle('pet:actions-cloud-list', async (event, before: unknown) => {
    const target = actionsTarget
    if (!fromWindow(event, actionsWindow) || !target ||
        (before !== undefined && typeof before !== 'string')) throw new Error('无效的公开动作请求')
    const [page, local] = await Promise.all([publicAssets.list('action', before), roleActionsList(target.id)])
    const cache = new Map(local.map((item) => [item.id,item]))
    return { ...page, items: page.items.map((item) => {
      const localId = publicActionLocalId(item.id)
      const stored = cache.get(localId)
      const cacheState = stored ? (item.version && item.version !== stored.cacheVersion ? 'outdated' : 'offline')
        : 'missing'
      return { ...item, cachedId: stored ? localId : undefined,
        cacheState, cacheBytes:stored?.cacheBytes, cacheRemovable:stored?.cacheDownloaded === true,
        compatible: item.roleId === target.id && item.frameWidth === (target.cellWidth ?? 192) && item.frameHeight === (target.cellHeight ?? 208),
        ...(item.roleId !== target.id ? { incompatibility: item.roleId === 'unbound' ? '未绑定角色' : '其他角色' } : {}) }
    }) }
  })
  ipcMain.handle('pet:actions-cloud-install', async (event, id: unknown) => {
    const target = actionsTarget
    if (!fromWindow(event, actionsWindow) || !target || typeof id !== 'string' || actionCloudBusy) throw new Error('暂时不能下载动作')
    actionCloudBusy = true
    try {
      const entry = await cachePublicAction(target, await publicAssets.manifest(id, 'action'))
      await refreshActions()
      return entry
    } finally { actionCloudBusy = false }
  })
  ipcMain.handle('pet:actions-cloud-clear-cache', async (event, id: unknown, bytes: unknown) => {
    const target = actionsTarget, owner = session.getAccount()?.id
    if (!fromWindow(event,actionsWindow) || !target || !owner || typeof id !== 'string' || typeof bytes !== 'number' ||
        !Number.isSafeInteger(bytes) || bytes <= 0 || actionCloudBusy) throw new Error('暂时不能清理下载缓存')
    actionCloudBusy = true
    try {
      const result = await actions.clearPublicCache(target.id,id,bytes,
        () => !quitting && fromWindow(event,actionsWindow) && target === actionsTarget && owner === session.getAccount()?.id)
      await refreshActions()
      return result
    } finally { actionCloudBusy = false }
  })
  ipcMain.handle('pet:actions-publish-local', async (event, roleId: unknown, id: unknown) => {
    const {owner,token,target}=assemblyContext(event,roleId)
    const window=actionsWindow
    const authorized=()=>!quitting && fromWindow(event,window) && actionsWindow===window && actionsTarget===target &&
      session.getAccount()?.id===owner && session.getToken()===token
    if (!localActionId(id) || actionCloudBusy || roleAssemblyKey(target.id)==='local-custom')
      throw new Error('请选用可同步的角色后再公开动作。')
    actionCloudBusy=true
    try {
      const item=await loadRoleAction(target.id,id)
      if (!authorized()) throw new Error('账号或角色已切换。')
      const {imageUrl, ...summary}=item
      if (summary.publicAssetId) return summary
      const bytes=Buffer.from(imageUrl.slice('data:image/webp;base64,'.length),'base64')
      const {name,frameWidth,frameHeight,frameMs}=summary
      const metadata={kind:'action' as const,roleId:target.id,name,frameWidth,frameHeight,frameMs}
      const published=await publicAssets.publish(token,metadata,new Map([['sheet.webp',bytes]]))
      if (published.roleId!==target.id) throw new Error('服务端返回的动作不属于此角色，未绑定。')
      try {
        const updated=await actions.linkPublicAsset(target.id,id,published.id,authorized)
        void refreshActions()
        return updated
      } catch { throw new Error('动作已公开，但未更新本机关联。请在动作库重试，不会自动给好友开放。') }
    } finally { actionCloudBusy=false }
  })
  ipcMain.handle('pet:actions-save', async (event, roleId: unknown, draftId: unknown, name: unknown, frameMs: unknown) => {
    const target = actionsTarget
    const token = session.getToken()
    if (!fromWindow(event, actionsWindow) || !target || roleId !== target.id || actionCloudBusy ||
        typeof draftId !== 'string' || typeof name !== 'string' || typeof frameMs !== 'number') throw new Error('无效的动作保存请求')
    if (!token) throw new Error('请先登录桌宠。上传后动作会向所有用户公开。')
    const { bytes, ...draft } = actions.publicDraft(target.id, draftId, name, frameMs)
    const publishedRole = /^(chibi-glasses|jingjing|xingjiuqi|public-[a-f0-9]{32})$/.test(target.id) ? target.id : 'unbound'
    actionCloudBusy = true
    try {
      const metadata = { ...draft, roleId: publishedRole, kind: 'action' as const }
      const result = await publicAssets.publish(token, metadata, new Map([['sheet.webp', bytes]]))
      try {
        const entry = await cachePublicAction(target, result, true)
        await refreshActions()
        return entry
      } catch { return { publicCacheIncomplete: true } as const }
    } finally { actionCloudBusy = false }
  })
  ipcMain.handle('pet:actions-load', (event, roleId: unknown, id: unknown) => {
    if (!fromWindow(event, actionsWindow) || !actionsTarget || roleId !== actionsTarget.id || typeof id !== 'string') return
    return loadRoleAction(actionsTarget.id, id)
  })

  ipcMain.on('pet:account-close', (event) => {
    if (fromWindow(event, accountWindow)) accountWindow?.close()
  })
  ipcMain.handle('pet:login', async (event, username: unknown, password: unknown) => {
    if (!fromWindow(event, accountWindow) || registerMode || loginRequest || registerRequest || typeof username !== 'string' ||
      !username.trim() || username.length > 128 || typeof password !== 'string' || !password || password.length > 256) {
      return { ok: false, message: '请输入有效的账号和密码。' }
    }
    const request = new AbortController()
    loginRequest = request
    try {
      return { ok: await session.login(username.trim(), password, request.signal), message: '登录请求已取消。' }
    } catch (error) {
      return { ok: false, message: error instanceof AuthError ? error.message : '无法连接桌宠服务，请稍后重试。' }
    } finally {
      if (loginRequest === request) loginRequest = undefined
    }
  })

  const badRegistration = { ok: false, message: '请在注册页面重新选择头像并填写资料。' } as const
  ipcMain.on('pet:account-mode', (event, mode: unknown) => {
    const page = accountWindow
    if (!page || !fromWindow(event, page) || (mode !== 'login' && mode !== 'register')) return
    registerMode = mode === 'register'
    if (!registerMode) {
      registerAvatar = undefined
      registerPickGeneration++
      registerRequest?.abort()
    }
    const bounds = page.getBounds()
    const { workArea } = screen.getDisplayMatching(bounds)
    const height = Math.min(registerMode ? 458 : 326, workArea.height)
    const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height))
    page.setBounds({ ...bounds, y, height })
  })
  ipcMain.on('pet:register-avatar-clear', (event) => {
    if (!fromWindow(event, accountWindow)) return
    registerPickGeneration++
    registerAvatar = undefined
  })
  ipcMain.handle('pet:register-avatar', async (event) => {
    const page = accountWindow
    if (!page || !fromWindow(event, page) || !registerMode || selectingRegisterAvatar || registerRequest) return badRegistration
    selectingRegisterAvatar = true
    const generation = ++registerPickGeneration
    try {
      const selected = await dialog.showOpenDialog(page, { title: '选择注册头像', properties: ['openFile'],
        filters: [{ name: 'PNG、JPG 或 WebP 图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
      const filename = selected.filePaths[0]
      if (selected.canceled || !filename) return { ok: false, canceled: true }
      if (generation !== registerPickGeneration || !registerMode || !fromWindow(event, accountWindow)) return badRegistration
      const image = await readProfileAvatar(filename, 1024 * 1024)
      if (generation !== registerPickGeneration || !registerMode || !fromWindow(event, accountWindow)) return badRegistration
      registerAvatar = image
      return { ok: true, name: basename(filename), preview: 'data:' + image.mime + ';base64,' + Buffer.from(image.bytes).toString('base64') }
    } catch {
      return { ok: false, message: '请选择不超过 1 MB 的 PNG、JPG 或 WebP 图片。' }
    } finally { selectingRegisterAvatar = false }
  })
  ipcMain.handle('pet:register', async (event, username: unknown, nickname: unknown, password: unknown) => {
    if (!fromWindow(event, accountWindow) || !registerMode || !registerAvatar || registerRequest || loginRequest || selectingRegisterAvatar ||
        typeof username !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/.test(username.trim()) ||
        typeof nickname !== 'string' || !nickname.trim() || [...nickname.trim()].length > 30 ||
        typeof password !== 'string' || [...password].length < 8 || Buffer.byteLength(password) > 72) return badRegistration
    const request = new AbortController()
    registerRequest = request
    try {
      await session.register(username.trim().toLowerCase(), nickname.trim(), password, registerAvatar, request.signal)
      registerAvatar = undefined
      return { ok: true }
    } catch (error) {
      return { ok: false, message: error instanceof AuthError
        ? error.status === 404 || error.status === 405 ? '后端尚未开放桌宠注册。' : error.message
        : '注册未确认，请检查网络。若账号已存在，可以直接尝试登录。' }
    } finally {
      if (registerRequest === request) registerRequest = undefined
    }
  })

  const badProfile = { ok: false, message: '请在个人资料窗口登录后重试。' } as const
  const profileError = (error: unknown) => ({ ok: false, message: error instanceof AuthError
    ? error.status === 404 || error.status === 405 ? '后端尚未开通桌宠个人资料。' : error.message
    : '暂时无法保存，请检查网络后重试。' } as const)
  ipcMain.on('pet:profile-close', (event) => {
    if (fromWindow(event, profileWindow)) profileWindow?.close()
  })
  ipcMain.handle('pet:profile-get', (event) => fromWindow(event, profileWindow) ? profileView() : badProfile)
  ipcMain.handle('pet:profile-nickname', async (event, nickname: unknown) => {
    const token = session.getToken()
    if (!fromWindow(event, profileWindow) || !token || profileBusy) return badProfile
    if (typeof nickname !== 'string' || !nickname.trim() || nickname.length > 60) return { ok: false, message: '昵称须为 1 到 30 个字符。' }
    profileBusy = true
    try { await session.saveNickname(nickname); return await profileView(token) }
    catch (error) { return profileError(error) }
    finally { profileBusy = false }
  })
  ipcMain.handle('pet:profile-bio', async (event, value: unknown) => {
    const token = session.getToken()
    if (!fromWindow(event, profileWindow) || !token || profileBusy) return badProfile
    if (typeof value !== 'string' || [...value.trim()].length > 120 || Buffer.byteLength(value) > 960) {
      return { ok: false, message: '简介不能超过 120 个字符。' }
    }
    profileBusy = true
    try { await session.saveBio(value.trim()); return await profileView(token) }
    catch (error) { return profileError(error) }
    finally { profileBusy = false }
  })
  ipcMain.handle('pet:profile-avatar', async (event) => {
    const token = session.getToken()
    const window = profileWindow
    if (!window || !fromWindow(event, window) || !token || profileBusy) return badProfile
    profileBusy = true
    try {
      const selected = await dialog.showOpenDialog(window, { title: '选择头像', properties: ['openFile'],
        filters: [{ name: 'PNG、JPG 或 WebP 图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
      if (selected.canceled || !selected.filePaths[0]) return { ok: false, canceled: true }
      if (token !== session.getToken() || !fromWindow(event, profileWindow)) return badProfile
      const image = await readProfileAvatar(selected.filePaths[0]).catch(() => undefined)
      if (!image) return { ok: false, message: '请选择不超过 3 MB 的 PNG、JPG 或 WebP 图片。' }
      if (token !== session.getToken() || !fromWindow(event, profileWindow)) return badProfile
      await session.saveAvatar(image)
      return await profileView(token)
    } catch (error) { return profileError(error) }
    finally { profileBusy = false }
  })
  ipcMain.handle('pet:profile-password', async (event, oldPassword: unknown, newPassword: unknown) => {
    if (!fromWindow(event, profileWindow) || !session.getToken() || profileBusy) return badProfile
    if (typeof oldPassword !== 'string' || !oldPassword || Buffer.byteLength(oldPassword) > 256 ||
        typeof newPassword !== 'string' || [...newPassword].length < 8 || Buffer.byteLength(newPassword) > 72 ||
        oldPassword === newPassword) return { ok: false, message: '新密码至少 8 个字符，且不能与原密码相同。' }
    const username = session.getAccount()?.username
    profileBusy = true
    try {
      await session.changePassword(oldPassword, newPassword)
      if (!quitting && !session.getAccount()) openAccount(username)
      return { ok: true }
    } catch (error) { return profileError(error) }
    finally { profileBusy = false }
  })

  const invalidChatRequest = { ok: false, message: '无效的桌宠消息请求' } as const
  ipcMain.on('pet:chat-open', (event) => {
    if (fromWindow(event, pet)) openChat()
  })
  ipcMain.on('pet:chat-close', (event) => {
    if (fromWindow(event, chatWindow)) chatWindow?.close()
  })
  ipcMain.on('pet:chat-remember-view', (event, view: unknown) => {
    if (!fromWindow(event, chatWindow) ||
        !(view === 'directory' || view === 'groups' || view === 'contacts' || view === 'heart' ||
          view === 'legacy' || isConversationId(view))) return
    const cached = chatCache.get()
    if (cached && cached.view !== view) {
      cached.view = view
      chatCache.save()
    }
  })
  ipcMain.on('pet:social-visit-done', (event) => {
    if (fromWindow(event, visitorWindow)) closeVisitor()
  })
  ipcMain.handle('pet:social-capabilities', async (event) => {
    if (!fromWindow(event, chatWindow)) return invalidChatRequest
    const token = session.getToken()
    const result = await chat.socialCapabilities()
    if (token !== session.getToken()) return invalidChatRequest
    if (result.ok) socialAvailable = result.data.version === 1
    return result
  })
  ipcMain.handle('pet:social-list', (event, conversationId: unknown, before: unknown) =>
    fromWindow(event, chatWindow) && isPrivateConversation(conversationId) && (before === undefined || isChatMessageId(before))
      ? chat.socialList(conversationId, before) : invalidChatRequest)
  ipcMain.handle('pet:social-record', (event, conversationId: unknown, id: unknown) =>
    fromWindow(event, chatWindow) && isPrivateConversation(conversationId) && isChatMessageId(id)
      ? chat.socialRecord(conversationId, id) : invalidChatRequest)
  ipcMain.handle('pet:social-visit-info', (event) =>
    fromWindow(event, chatWindow) && session.getToken() ? { custom: !socialRole(role.id) } : invalidChatRequest)
  ipcMain.handle('pet:social-send-visit', async (event, conversationId: unknown, clientId: unknown) => {
    const token = session.getToken(), visual = role
    if (!fromWindow(event, chatWindow) || !token || !rolePainted ||
        !isPrivateConversation(conversationId) || !isSocialClientId(clientId)) return invalidChatRequest
    const builtin = socialRole(visual.id)
    const capability = await chat.socialCapabilities()
    const version = capability.ok ? capability.data.visitVersion : undefined
    const canSendVisitArt = capability.ok && capability.data.visitArtVersion === 1
    let frame: string | undefined
    if (!builtin) {
      if (version !== 2) {
        return { ok: false, message: '服务端还不支持自定义桌宠串门，没有发送；不会换成默认角色。' }
      }
      try {
        const reference = roleReferenceFrame(visual)
        const bytes = await localRoleReferenceSheet(root, visual, reference)
        const png = await withAiCanvas((run) => encodeRoleReference(reference, bytes, run, true))
        frame = 'data:image/png;base64,' + png.toString('base64')
        if (!isPhotoRoleFrame(frame)) throw new Error()
      } catch {
        return { ok: false, message: '当前角色的串门素材无法读取，没有发送。' }
      }
    }
    if (token !== session.getToken() || visual !== role || !fromWindow(event, chatWindow)) {
      return { ok: false, message: '角色或账号已切换，请重新确认送花。' }
    }
    let visitArt: string | undefined
    if (canSendVisitArt) {
      try {
        const choices = await roleExtraChoices(visual)
        const special = [...choices.values()].find(choice => flowerOfferName(choice.name))
        const offer = special ? await loadRoleExtraChoice(visual, special) : undefined
        visitArt = await withAiCanvas((run) => buildVisitArt(root, visual, run, offer))
      } catch { /* Same-role legacy playback stays available if optional art cannot be encoded. */ }
    }
    if (token !== session.getToken() || visual !== role || !fromWindow(event, chatWindow)) {
      return { ok: false, message: '角色或账号已切换，请重新确认送花。' }
    }
    const receipt = await chat.socialVisit(conversationId, clientId, builtin ?? 'local-custom', frame, visitArt)
    if (receipt.ok && token === session.getToken() && isChatMessageId(receipt.data.id) && !state.chatActions?.includes(receipt.data.id)) {
      recordChatAction(receipt.data.id)
      const detail = builtin && !receipt.data.hasVisitArt ? receipt : await chat.socialRecord(conversationId, receipt.data.id)
      if (detail.ok && token === session.getToken() && detail.data.canReplay) showVisit(detail.data, 'leave')
    }
    return receipt
  })
  let photoPreview: { id: string; visual: RoleVisual; token: string; pose: string } | undefined
  ipcMain.handle('pet:social-photo-preview', async (event, pose: unknown) => {
    const token = session.getToken(), visual = role, owner = chatWindow
    if (!fromWindow(event, owner) || !token || !rolePainted || typeof pose !== 'string') return invalidChatRequest
    const legacy = visual.id === DEFAULT_ROLE.id && !visual.motions
    const motions = ROLE_MOTIONS.filter((key) => legacy || visual.motions?.[key])
    const stillCurrent = () => visual === role && token === session.getToken() && owner === chatWindow && fromWindow(event, owner)
    const id = crypto.randomUUID()
    // Reserve the newest preview before awaits so an older slow read cannot replace it.
    const preview = { id, visual, token, pose }
    photoPreview = preview
    try {
      const extras = await roleExtraChoices(visual)
      if (!stillCurrent() || photoPreview !== preview) return { ok: false, message: '角色已变化，请刷新预览。' }
      const basic = { ok: true, id, name: visual.displayName, roleId: visual.id, pose, motions,
        extras: [...extras].map(([id,{name,publicId}]) => ({ id, name, source: publicId ? 'public' : 'local' })) }
      if (pose.startsWith('extra:')) {
        const choice = extras.get(pose.slice(6))
        const extra = choice && await loadRoleExtraChoice(visual, choice)
        if (!stillCurrent() || photoPreview !== preview) return { ok: false, message: '角色已变化，请刷新预览。' }
        if (!extra) throw new Error('该动作的缓存暂不可用')
        return { ...basic, sheet: extra.imageUrl, width: extra.frameWidth, height: extra.frameHeight,
          row: 0, column: Math.floor(extra.frameCount / 2) }
      }
      if (legacy && motions.includes(pose)) return { ...basic, legacy: true }
      const motion = motions.includes(pose) ? visual.motions?.[pose] : undefined
      const index = pose === 'idle' ? 0 : Math.floor((motion?.frames.length ?? 0) / 2)
      const sheet = motion && (visual.assetUrls?.[motion.sheet] ??
        (socialRole(visual.id) ? '../assets/roles/' + visual.id + '/' + motion.sheet : undefined))
      if (!motion || !sheet || !visual.cellWidth || !visual.cellHeight) throw new Error()
      return { ...basic, sheet, width: visual.cellWidth, height: visual.cellHeight, row: motion.row,
        column: motion.frames[index], effect: visual.effects ? motion.effectFrames?.[index] : undefined }
    } catch {
      return { ok: false, message: '当前角色的这个动作无法读取，请刷新或换个动作。' }
    }
  })
  const confirmedPhotoPose = (id: unknown, pose: unknown, frame: unknown) => {
    if (!photoPreview || id !== photoPreview.id || photoPreview.visual !== role ||
        photoPreview.token !== session.getToken() || pose !== photoPreview.pose || !isPhotoRoleFrame(frame)) return
    // Keep compatibility with existing photo-v2 readers: the snapshot, not the legacy pose key, is authoritative.
    return isSocialPose(pose) ? pose : 'idle'
  }
  const stalePhoto = { ok: false, message: '角色或预览已经变化，请重新预览再确认。' } as const
  ipcMain.handle('pet:social-invite-photo', (event, conversationId: unknown, clientId: unknown, pose: unknown, previewId: unknown, frame: unknown) => {
    if (!fromWindow(event, chatWindow) || !isPrivateConversation(conversationId) || !isSocialClientId(clientId)) return invalidChatRequest
    const wirePose = confirmedPhotoPose(previewId, pose, frame)
    return wirePose && isPhotoRoleFrame(frame) ? chat.socialPhotoInvite(conversationId, clientId, 'local-custom', wirePose, frame) : stalePhoto
  })
  ipcMain.handle('pet:social-photo-respond', (event, conversationId: unknown, id: unknown, action: unknown, pose: unknown, previewId: unknown, frame: unknown) => {
    if (!fromWindow(event, chatWindow) || !isPrivateConversation(conversationId) || !isChatMessageId(id)) return invalidChatRequest
    if (action === 'reject' || action === 'cancel') return chat.socialPhotoRespond(conversationId, id, action)
    if (action !== 'accept') return invalidChatRequest
    const wirePose = confirmedPhotoPose(previewId, pose, frame)
    return wirePose && isPhotoRoleFrame(frame) ? chat.socialPhotoRespond(conversationId, id, action, 'local-custom', wirePose, frame) : stalePhoto
  })
  ipcMain.handle('pet:social-play-visit', async (event, conversationId: unknown, id: unknown) => {
    if (!fromWindow(event, chatWindow) || !isPrivateConversation(conversationId) || !isChatMessageId(id)) return invalidChatRequest
    const token = session.getToken()
    const receipt = await chat.socialRecord(conversationId, id)
    if (!receipt.ok) return receipt
    if (token !== session.getToken() || receipt.data.type !== 'visit' || receipt.data.canReplay !== true) return invalidChatRequest
    if (!socialRole(receipt.data.roleId) && !receipt.data.roleFrame && !isVisitArt(receipt.data.visitArt)) {
      return { ok: false, message: '这次串门的角色素材暂不可用，不会换成默认角色。' }
    }
    return showVisit(receipt.data, receipt.data.mine ? 'leave' : 'enter')
      ? { ok: true } : { ok: false, message: '桌宠正在忙或角色素材不可用，请稍后再看。' }
  })
  ipcMain.handle('pet:social-save-photo', async (event, conversationId: unknown, id: unknown, content: unknown) => {
    const owner = chatWindow
    if (!owner || !fromWindow(event, owner) || !isPrivateConversation(conversationId) || !isChatMessageId(id)) return invalidChatRequest
    const png = readSocialPhoto(content)
    if (!png) return { ok: false, message: '预览图片无效，请重新生成。' }
    const token = session.getToken()
    try {
      const receipt = await chat.socialRecord(conversationId, id)
      if (!receipt.ok) return receipt
      if (receipt.data.type !== 'photo' || receipt.data.status !== 'accepted' || receipt.data.canExport !== true ||
          token !== session.getToken() || !fromWindow(event, owner)) return invalidChatRequest
      const dest = await dialog.showSaveDialog(owner, { title: '保存双人合照', defaultPath: '醒酒器桌宠双人合照.png',
        filters: [{ name: 'PNG 图片', extensions: ['png'] }] })
      if (dest.canceled || !dest.filePath) return { ok: false, canceled: true }
      if (!fromWindow(event, owner) || token !== session.getToken()) return invalidChatRequest
      const staged = join(dirname(dest.filePath), '.pet-photo-' + crypto.randomUUID())
      try {
        writeFileSync(staged, png, { flag: 'wx', mode: 0o600 })
        renameSync(staged, dest.filePath)
      } finally { rmSync(staged, { force: true }) }
      return { ok: true }
    } catch { return { ok: false, message: '保存失败，请换个位置重试。' } }
  })
  ipcMain.on('pet:chat-open-actions', (event) => { if (fromWindow(event, chatWindow)) openActionLibrary() })
  ipcMain.handle('pet:chat-role-reminders', (event, id: unknown) =>
    fromWindow(event, chatWindow) && isConversationId(id) && !isGroupChatId(id)
      ? chat.roleReminders(id) : invalidChatRequest)
  ipcMain.handle('pet:chat-quick-reminders', (event) => {
    const account = session.getAccount()
    if (!fromWindow(event, chatWindow) || !account) return invalidChatRequest
    return { ok: true, data: quickReminderPrefs.read(account.id) }
  })
  ipcMain.handle('pet:chat-quick-reminders-save', (event, value: unknown) => {
    const account = session.getAccount()
    if (!fromWindow(event, chatWindow) || !account) return invalidChatRequest
    try { return { ok: true, data: quickReminderPrefs.save(account.id, value) } }
    catch { return { ok: false, message: '未能保存本机提醒，请检查内容后重试。' } }
  })
  ipcMain.handle('pet:chat-friends', async (event, fresh: unknown) => {
    if (!fromWindow(event, chatWindow)) return invalidChatRequest
    const selfId = session.getAccount()?.id
    const token = session.getToken()
    const result = await chat.friends(fresh === true)
    if (token !== session.getToken()) return invalidChatRequest
    return result.ok ? { ...result, data: { ...result.data, selfId } } : result
  })
  ipcMain.handle('pet:chat-presence', async (event, userIds: unknown, conversationId: unknown) => {
    const owner = chatWindow
    const token = session.getToken()
    const scope = presenceScope(userIds, conversationId)
    if (!owner?.isVisible() || !fromWindow(event, owner) || !token || !scope) return
    const data = await fetchPetPresence(origin, token, scope).catch(() => undefined)
    if (data && owner === chatWindow && token === session.getToken()) return data
  })
  const validGroupMembers = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.length >= 1 &&
    ids.length <= 19 && ids.every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)) && new Set(ids).size === ids.length
  ipcMain.handle('pet:chat-group-create', (event, name: unknown, ids: unknown) =>
    fromWindow(event, chatWindow) && typeof name === 'string' && [...name.trim()].length >= 1 && [...name.trim()].length <= 40 && validGroupMembers(ids)
      ? chat.createGroup(name.trim(), ids) : invalidChatRequest)
  ipcMain.handle('pet:chat-group-add', (event, id: unknown, ids: unknown) =>
    fromWindow(event, chatWindow) && isGroupChatId(id) && validGroupMembers(ids)
      ? chat.addGroupMembers(id, ids) : invalidChatRequest)
  ipcMain.handle('pet:chat-group-leave', (event, id: unknown) =>
    fromWindow(event, chatWindow) && isGroupChatId(id) ? chat.leaveGroup(id) : invalidChatRequest)
  ipcMain.handle('pet:chat-contact-profile', (event, userId: unknown, groupId: unknown) =>
    fromWindow(event, chatWindow) && isChatMessageId(userId) && (groupId === undefined || isGroupChatId(groupId))
      ? chat.contactProfile(userId, groupId) : invalidChatRequest)
  ipcMain.handle('pet:chat-group-friend-request', (event, peerId: unknown, groupId: unknown) =>
    fromWindow(event, chatWindow) && isChatMessageId(peerId) && isGroupChatId(groupId)
      ? chat.groupFriendRequest(peerId, groupId) : invalidChatRequest)
  ipcMain.handle('pet:chat-group-invitation-respond', (event, id: unknown, action: unknown) =>
    fromWindow(event, chatWindow) && isChatMessageId(id) && (action === 'accept' || action === 'reject')
      ? chat.respondGroupInvitation(id, action) : invalidChatRequest)
  ipcMain.handle('pet:chat-friend-lookup', (event, code: unknown) =>
    fromWindow(event, chatWindow) && isFriendCode(code) ? chat.friendLookup(code) : invalidChatRequest)
  ipcMain.handle('pet:chat-friend-request', (event, code: unknown) =>
    fromWindow(event, chatWindow) && isFriendCode(code) ? chat.friendRequest(code) : invalidChatRequest)
  ipcMain.handle('pet:chat-friend-respond', (event, id: unknown, action: unknown) =>
    fromWindow(event, chatWindow) && isChatMessageId(id) && (action === 'accept' || action === 'reject')
      ? chat.friendRespond(id, action) : invalidChatRequest)
  ipcMain.handle('pet:chat-friend-change', (event, id: unknown, action: unknown) =>
    fromWindow(event, chatWindow) && isFriendshipId(id) && (action === 'remove' || action === 'block' || action === 'unblock')
      ? chat.friendChange(id, action) : invalidChatRequest)
  ipcMain.handle('pet:chat-history', (event, before: unknown, conversationId: unknown, fresh: unknown) =>
    fromWindow(event, chatWindow) && (before === undefined || isChatMessageId(before)) &&
      (conversationId === undefined || isConversationId(conversationId))
      ? chat.history(before, conversationId, fresh === true) : invalidChatRequest)
  ipcMain.handle('pet:chat-avatar', async (event, url: unknown) => {
    if (!fromWindow(event, chatWindow) || typeof url !== 'string' || url.length > 2048) return
    const account = session.getAccount()
    if (!account) return
    const image = await avatars.get(account.id, 'admin', url, url)
    if (fromWindow(event, chatWindow) && session.getAccount()?.id === account.id) {
      return image
    }
  })
  ipcMain.handle('pet:chat-read', (event, id: unknown, conversationId: unknown) =>
    fromWindow(event, chatWindow) && chatWindow?.isFocused() && isChatMessageId(id) &&
      (conversationId === undefined || isConversationId(conversationId))
      ? chat.read(id, conversationId) : invalidChatRequest)
  ipcMain.handle('pet:chat-confirm-reminder', async (event, id: unknown, conversationId: unknown) => {
    if (!fromWindow(event, chatWindow) || !isChatMessageId(id) || !isConversationId(conversationId) || isGroupChatId(conversationId)) return invalidChatRequest
    const notice = active
    const result = await chat.confirmReminder(id, conversationId)
    if (result.ok && active === notice && notice?.confirmConversation === conversationId && notice.reminder.id === id) dismiss()
    return result
  })

  async function sendDesktopHeart(clientId: string, token: string) {
    const failure = { ok: false, message: '暂时无法确认爱心是否送达，请重试。' } as const
    let result: Awaited<ReturnType<typeof chat.send>>
    try {
      const contacts = await chat.friends(true)
      if (token !== session.getToken() || quitting) return invalidChatRequest
      if (!contacts.ok) result = contacts
      else {
        let conversationId: string | undefined
        if (!contacts.data.legacy) {
          const available = contacts.data.friendships.filter((friend) => friend.canSend && friend.status === 'active')
          if (available.length !== 1) {
            openChat(available.length ? 'heart' : 'contacts')
            return { ok: false, message: available.length ? '请选择收件人' : '请先添加好友' } as const
          }
          conversationId = available[0].conversationId
        }
        result = await chat.send({ clientId, kind: 'heart', conversationId })
      }
    } catch { result = failure }
    if (token === session.getToken()) {
      if (result.ok) showDesktopToast('已发送爱心。', 'success')
      else showDesktopToast(result.message || failure.message, 'warning')
    }
    return result
  }

  ipcMain.handle('pet:chat-send', async (event, value: Partial<ChatSend> | null) => {
    const fromPet = fromWindow(event, pet)
    if ((!fromPet && !fromWindow(event, chatWindow)) || !value || typeof value.clientId !== 'string' ||
      !/^[a-f0-9-]{36}$/i.test(value.clientId) ||
      !(value.kind === 'heart' || (!fromPet && ((value.kind === 'text' && typeof value.text === 'string' &&
        value.text.trim().length > 0 && value.text.length <= 500) ||
        (value.kind === 'reminder' && (value.reminderId === undefined && value.reminderRole === undefined
          ? ((value.text === undefined && typeof value.preset === 'string' && Object.hasOwn(chatPresets, value.preset)) ||
             (value.preset === undefined && isPersonalReminderText(value.text)))
          : isRoleReminderId(value.reminderId) && typeof value.reminderRole === 'string' && /^[a-z0-9-]{1,50}$/.test(value.reminderRole) &&
            isConversationId(value.conversationId) && !isGroupChatId(value.conversationId) &&
            value.preset === undefined && isPersonalReminderText(value.text))) ||
        (value.kind === 'knock' && isConversationId(value.conversationId) && !isGroupChatId(value.conversationId) &&
          value.text === undefined && value.preset === undefined && value.reminderId === undefined))))) return invalidChatRequest
    const token = session.getToken()
    if (!token) {
      openAccount()
      return { ok: false, message: '请先登录桌宠账号。' }
    }
    const conversationId = value.conversationId
    if (conversationId !== undefined && (!isConversationId(conversationId) || fromPet)) return invalidChatRequest
    if (fromPet) return value.mentionIds === undefined ? sendDesktopHeart(value.clientId, token) : invalidChatRequest
    if (isGroupChatId(conversationId) && value.kind !== 'text') return invalidChatRequest
    const mentionIds = value.mentionIds
    const ownId = session.getAccount()?.id
    if (mentionIds !== undefined && (!isGroupChatId(conversationId) || value.kind !== 'text' ||
        !Array.isArray(mentionIds) || mentionIds.length < 1 || mentionIds.length > 5 ||
        mentionIds.some((id) => typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || id === ownId) ||
        new Set(mentionIds).size !== mentionIds.length)) return invalidChatRequest
    // Keep the validated action identity on the wire; text alone is a different, generic reminder.
    const result = await chat.send({ clientId: value.clientId, kind: value.kind, text: value.text, preset: value.preset,
      conversationId, ...(value.kind === 'reminder' && value.reminderId !== undefined
        ? { reminderId: value.reminderId, reminderRole: value.reminderRole } : {}),
      ...(mentionIds ? { mentionIds } : {}) })
    return result
  })

  function contextMenu(visible = pet.isVisible()) {
    const account = session.getAccount()
    const updateMenu = updates.menu()
    const template: MenuItemConstructorOptions[] = [
      {
        label: (visible ? '隐藏' : '显示') + (rolePainted ? role.displayName : '桌宠'),
        click: () => {
          if (pet.isVisible()) pet.hide()
          else pet.showInactive()
        },
      },
      ...(account ? ([
        { label: '桌宠聊天', click: () => { if (session.getAccount()) openChat() } },
        { label: '角色选择…', click: openRolePicker },
        ...(aiStudioEnabled ? [{ label: 'AI 创作…', click: () => openAiStudioPreview() }] : []),
        { label: '动作', submenu: [
          ...menuActions.map((item): MenuItemConstructorOptions => ({ label: item.name, click: () => void requestLocalAction(item.id) })),
          { label: '打开动作库…', click: () => openActionLibrary() },
        ] },
      ] satisfies MenuItemConstructorOptions[]) : []),
      { type: 'separator' },
      account ? { label: '账号 · ' + (account.nickname || account.username), submenu: [
        { label: '个人资料…', click: openProfile },
        { label: '切换账号…', click: () => openAccount() },
        { label: '退出登录', click: () => { accountWindow?.close(); session.logout() } },
      ] } : { label: '登录桌宠账号…', click: () => openAccount() },
      ...(account ? [{ label: '我的定时提醒…', click: openPersonalReminders }] : []),
      ...(account && mcpSupported ? [{ label: '本机 MCP…', click: openMcpSettings }] : []),
      ...lifecycle.menuItems(() => syncPetVisibility(pet.isVisible())),
      ...(updateMenu ? [updateMenu] : []),
      { label: '关于醒酒器', click: () => {
        void shell.openExternal('https://www.giovan.cn').catch(() =>
          showDesktopToast('无法打开默认浏览器，请手动访问 www.giovan.cn。', 'warning'))
      } },
      { label: '退出', click: () => app.quit() },
    ]
    return Menu.buildFromTemplate(template)
  }

  function syncPetVisibility(visible: boolean) {
    tray.setContextMenu(contextMenu(visible))
    if (!pet.webContents.isDestroyed()) pet.webContents.send('pet:visibility', visible)
    syncChatBadge()
  }

  const stopWatchingTyping = watchTyping(pet, (active) => {
    typing = active
    if (!pet.webContents.isDestroyed()) pet.webContents.send('pet:typing', typing)
    if (!typing) showNext()
  })
  syncPetVisibility(pet.isVisible())
  pet.on('show', () => {
    syncPetVisibility(true)
    warmRandomActions()
    showNext()
  })
  pet.on('hide', () => {
    closeVisitor()
    chatWindow?.close()
    if (active?.fromChat) dismiss()
    syncPetVisibility(false)
  })
  // Chromium 的页面可见性可能受遮挡和后台节流影响，动画以桌宠窗口自身为准。
  let restoreRoleAfterLoad = false
  pet.webContents.on('did-start-loading', () => {
    restoreRoleAfterLoad = false
    petCanShowIncomingActions = false
    rolePainted = false
    roleEpoch++
    roleCheck?.finish(false)
  })
  pet.webContents.on('did-finish-load', () => {
    restoreRoleAfterLoad = true
  })
  pet.webContents.on('did-stop-loading', () => {
    // Electron 在 did-finish-load 时仍可能标记主页面正在加载；等真正结束再要求渲染首帧。
    if (!restoreRoleAfterLoad || pet.webContents.isLoadingMainFrame()) return
    restoreRoleAfterLoad = false
    void restoreAccountRole().then(() => {
      if (pet.isDestroyed() || pet.webContents.isLoadingMainFrame()) return
      petCanShowIncomingActions = rolePainted
      showNext()
    })
    pet.webContents.send('pet:typing', typing)
    syncPetVisibility(pet.isVisible())
  })
  pet.webContents.on('context-menu', () => contextMenu().popup({ window: pet }))
  if (process.platform === 'win32') tray.on('click', () => tray.popUpContextMenu())
  pet.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    pet.hide()
  })
  bubble.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    dismiss()
  })
  app.on('activate', () => pet.showInactive())
  app.on('second-instance', revealPet)
  app.on('window-all-closed', () => app.quit())

  pet.on('move', () => {
    if (active) placeBubble()
    if (chatWindow?.isVisible()) placeChat(chatWindow)
  })
  ipcMain.on('pet:drag', (event, phase: unknown) => {
    if (event.sender !== pet.webContents || event.senderFrame !== pet.webContents.mainFrame) return
    const cursor = screen.getCursorScreenPoint()
    if (phase === 'start') {
      const bounds = pet.getBounds()
      drag = { start: cursor, position: { x: bounds.x, y: bounds.y }, lastX: cursor.x, moved: false }
      return
    }
    if (!drag) return

    if (phase === 'move') {
      const dx = cursor.x - drag.start.x
      const dy = cursor.y - drag.start.y
      // 允许点击时有少量抖动，并用屏幕坐标判断方向，避免窗口移动影响位移。
      if (!drag.moved && Math.max(Math.abs(dx), Math.abs(dy)) < 5) return
      drag.moved = true
      pet.setPosition(drag.position.x + dx, drag.position.y + dy)
      if (Math.abs(cursor.x - drag.lastX) >= 2) {
        const motion = cursor.x < drag.lastX ? 'runLeft' : 'runRight'
        drag.lastX = cursor.x
        if (drag.motion !== motion) {
          drag.motion = motion
          playMotion(motion)
        }
      }
      return
    }

    if (phase === 'end' || phase === 'cancel') {
      const { moved, notice } = drag
      drag = undefined
      if (moved) {
        placePet(pet.getBounds())
        const { x, y } = pet.getBounds()
        state.position = { x, y }
        save()
      }
      playMotion(phase === 'end' && !moved ? 'gesture' : 'idle')
      if (notice && notice === active) playNoticeMotion(notice)
      showNext()
    }
  })
  const adjustPosition = () => {
    placePet(pet.getBounds())
    if (active) placeBubble()
    if (chatWindow?.isVisible()) placeChat(chatWindow)
  }
  screen.on('display-removed', adjustPosition)
  screen.on('display-metrics-changed', adjustPosition)

  let lastCheck = Date.now()
  let accountReminderSince = 0

  function checkReminders() {
    if (quitting) return
    const now = Date.now()
    const pendingKeys = [...state.shown, ...queue.flatMap((item) => item.key ? [item.key] : [])]
    if (now < accountReminderSince) accountReminderSince = 0
    // 时钟回退后，已弹规则仍由已展示标记去重，不因旧保存时间阻塞后续提醒。
    const savedAt = Math.min(state.reminderEffectiveAt ?? 0, now)
    const rules = accountId ? state.localReminderRules : undefined
    queue.push(...getDueReminders(now, lastCheck, pendingKeys, {
      rules: rules ?? null, lastCheck, effectiveAt: Math.max(savedAt, accountReminderSince),
      replaceBuiltins: rules !== undefined, onceEffectiveAt: Math.max(savedAt, accountReminderSince),
    }))
    lastCheck = now
    showNext()
  }

  function mcpDesired() {
    return state.mcpEnabled ?? (!app.isPackaged && process.env.PETS_ENABLE_MCP === '1')
  }
  function mcpView() {
    return { enabled:mcpDesired(), status:mcpStatus, shell:process.platform === 'win32' ? 'PowerShell' : '终端' }
  }
  function publishMcpView() {
    if (mcpSettings && !mcpSettings.isDestroyed() && !mcpSettings.webContents.isDestroyed())
      mcpSettings.webContents.send('pet:mcp-state',mcpView())
  }
  function confirmMcpImport(message: string, detail: string, signal: AbortSignal) {
    return desktopFeedback.show({
      type: 'question', title: '导入本机桌宠素材', message, detail, confirmLabel: '导入本机',
    }, true, signal)
  }
  function syncDesktopMcp() {
    const owner = accountId === session.getAccount()?.id && session.getToken() ? accountId : undefined
    if (!quitting && mcpSupported && owner && mcpDesired() && mcpOwner === owner && desktopMcp) return
    codexRegistration?.abort()
    const previous = desktopMcp
    desktopMcp = undefined
    mcpOwner = undefined
    previous?.close()
    mcpStatus = 'off'
    if (quitting || !mcpSupported || !owner || !mcpDesired()) { publishMcpView(); return }
    mcpOwner = owner
    mcpStatus = 'starting'
    try {
      // Treat MCP as optional: a damaged adapter must never block desktop startup.
      const { mcpRoot, mcpInbox, readMcpAction, startDesktopMcp } = require('./pets-mcp') as typeof import('./pets-mcp')
      const directory = mcpRoot()
      const started = startDesktopMcp(async (name, args, signal) => {
        const account = session.getAccount(), token = session.getToken()
        if (quitting || !account || !token || account.id !== owner || desktopMcp !== started) throw new Error('请先登录本机桌宠。')
        const authorized = () => !quitting && desktopMcp === started && !signal.aborted && session.getToken() === token && session.getAccount()?.id === account.id
        if (name === 'pets_import_role') {
          if (!authorized() || roleOperation) throw new Error('暂时不能导入角色，请稍后重试。')
          roleOperation = true
          const canceled = new Error('已取消角色导入。')
          try {
            const folder = join(mcpInbox(directory), args.folderName as string)
            // 角色库先读取并校验素材，确认后提交相同的内容，避免确认期间替换收件箱素材。
            const id = await roles.importFolder(folder, async visual => {
              if (/^public-[a-f0-9]{32}$/.test(visual.id)) throw new Error('本机角色不能使用公开角色 ID。')
              if (!await verifyRoleVisual(visual)) return false
              if (!authorized()) throw new Error('角色导入授权已失效。')
              const accepted = await confirmMcpImport('将「' + visual.displayName + '」加入角色库？',
                '导入后可在角色选择里启用。素材保存在本机。', signal)
              if (!accepted) throw canceled
              return true
            }, authorized)
            if (rolePicker && !rolePicker.isDestroyed()) rolePicker.webContents.send('pet:role-current-changed')
            return { imported:true, roleId:id }
          } catch (error) {
            if (error === canceled) return { imported:false }
            throw error
          } finally { roleOperation = false }
        }
        const listed = roles.list(account, role.id)
        const selected = args.roleId === undefined ? role.id : args.roleId
        if (name === 'pets_list_roles') {
          return { roles: listed.flatMap(item => {
            try {
              const frame = roleReferenceFrame(roles.candidate(item.id))
              return [{id:item.id, name:item.displayName, selected:item.selected, frameWidth:frame.width, frameHeight:frame.height}]
            } catch { return [] }
          }) }
        }
        if (typeof selected !== 'string' || !listed.some(item => item.id === selected)) throw new Error('这个角色未安装或不可用。')
        const visual = roles.candidate(selected)
        const frame = roleReferenceFrame(visual)
        const reference = { roleId: selected, name: visual.displayName, frameWidth: frame.width, frameHeight: frame.height, format: 'PNG' }
        if (name === 'pets_get_role_reference') {
          if (args.exportPng !== true) return { ...reference, exported: false }
          // Show a deliberate, local save operation. Never provide image bytes or paths to the MCP client.
          if (!pet.isVisible()) pet.showInactive()
          const result = await downloadRoleReference(pet, {local:visual}, authorized)
          return { ...reference, exported: !result.canceled }
        }
        if (name !== 'pets_validate_action' && name !== 'pets_import_action') throw new Error('MCP 工具不可用。')
        const bytes = await readMcpAction(directory, args.fileName as string)
        const frameCount = inspectActionSheet(bytes, frame.width, frame.height)
        if (!authorized()) throw new Error('登录状态已变更，未继续校验。')
        const invalidFrame = await withAiCanvas(async run => {
          const script = `(async () => {
            const img = new Image()
            img.src = ${JSON.stringify('data:image/webp;base64,' + bytes.toString('base64'))}
            await img.decode()
            const c=document.createElement('canvas'), w=${frame.width}, h=${frame.height}
            c.width=w;c.height=h
            const ctx=c.getContext('2d',{willReadFrequently:true})
            for(let i=0;i<${frameCount};i++){
              ctx.clearRect(0,0,w,h)
              ctx.drawImage(img,i*w,0,w,h,0,0,w,h)
              const data=ctx.getImageData(0,0,w,h).data
              let transparent=false,visible=false
              for(let p=3;p<data.length;p+=4){if(data[p]===0)transparent=true;else if(data[p]>24)visible=true;if(transparent&&visible)break}
              if(!visible)return '第 '+(i+1)+' 帧为空。'
              if(!transparent)return '第 '+(i+1)+' 帧没有透明背景。'
            }
            return ''
          })()`
          try { return await run(script) }
          catch { throw new Error('WebP 图集无法解码。') }
        })
        if (!authorized()) throw new Error('登录状态已变更，未继续校验。')
        if (typeof invalidFrame !== 'string') throw new Error('WebP 图集无法解码。')
        if (invalidFrame) throw new Error(invalidFrame)
        const frameMs = (args.frameMs as number | undefined) ?? 90
        if (name === 'pets_validate_action') return { valid:true, roleId:selected, frameWidth:frame.width, frameHeight:frame.height, frameCount, frameMs }
        if (roleOperation) throw new Error('请等当前角色操作完成再试。')
        roleOperation = true
        try {
          const target = roles.candidate(selected)
          const size = roleReferenceFrame(target)
          if (size.width !== frame.width || size.height !== frame.height || target.displayName !== visual.displayName)
            throw new Error('目标角色已变更，请重新导入。')
          const actionName = (args.name as string).trim()
          const accepted = await confirmMcpImport('将「' + actionName + '」加入「' + target.displayName + '」的动作库？',
            frameCount + ' 帧，' + frameMs + ' 毫秒/帧。仅当前账号在本机可用。', signal)
          if (!accepted) return { imported:false }
          const action = await actions.saveGenerated({ id:selected, frameWidth:frame.width, frameHeight:frame.height },
            actionName, frameMs, bytes, account.id, authorized)
          if (actionsWindow && !actionsWindow.isDestroyed() && actionsTarget?.id === selected)
            actionsWindow.webContents.send('pet:actions-local-changed', selected)
          void refreshActions()
          return { imported:true, action }
        } finally { roleOperation = false }
      }, directory)
      desktopMcp = started
      void started.ready.then(() => {
        if (desktopMcp !== started || quitting) return
        mcpStatus = 'ready'
        publishMcpView()
      }, () => {
        if (desktopMcp !== started || quitting) return
        desktopMcp = undefined
        mcpStatus = 'error'
        publishMcpView()
      })
    } catch { mcpStatus = 'error' }
    publishMcpView()
  }
  function openMcpSettings() {
    if (quitting || !mcpSupported || !session.getAccount()) return
    if (mcpSettings && !mcpSettings.isDestroyed()) { mcpSettings.focus(); return }
    const area = screen.getDisplayMatching(pet.getBounds()).workArea
    const width = Math.min(420, area.width), height = Math.min(336, area.height)
    const window = new BrowserWindow({
      ...windowOptions, show:false, width, height, alwaysOnTop:false,
      x:area.x + Math.round((area.width-width)/2), y:area.y + Math.round((area.height-height)/2),
      webPreferences:{preload:join(__dirname,'mcp-settings-preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false},
    })
    mcpSettings = window
    window.webContents.on('will-navigate',event => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({action:'deny'}))
    window.once('ready-to-show',() => { window.show(); window.focus() })
    window.on('closed',() => { if (mcpSettings === window) mcpSettings = undefined })
    void window.loadFile(join(root,'ui','mcp-settings.html')).catch(() => window.destroy())
  }
  function requireMcpSettings(event: IpcMainEvent | IpcMainInvokeEvent) {
    if (quitting || !fromWindow(event,mcpSettings) || !accountId || session.getAccount()?.id !== accountId || !session.getToken())
      throw new Error('请重新登录后打开本机 MCP。')
  }
  ipcMain.handle('pet:mcp-get',event => { requireMcpSettings(event); return mcpView() })
  ipcMain.handle('pet:mcp-set',(event,enabled:unknown) => {
    requireMcpSettings(event)
    if (typeof enabled !== 'boolean') throw new Error('开关状态无效。')
    const previous = state.mcpEnabled
    state.mcpEnabled = enabled
    if (!save()) { state.mcpEnabled = previous; throw new Error('未能保存设置，请重试。') }
    syncDesktopMcp()
    return mcpView()
  })
  function mcpAdapter() {
    // asarUnpack retains the app.asar-relative module entry as well as a real CLI file.
    return app.isPackaged
      ? join(process.resourcesPath,'app.asar.unpacked','build','pets-mcp.js')
      : join(__dirname,'pets-mcp.js')
  }
  ipcMain.handle('pet:mcp-connect',async event => {
    requireMcpSettings(event)
    if (mcpStatus !== 'ready' || codexRegistration) return 'failed'
    const controller = new AbortController()
    codexRegistration = controller
    try {
      const { registerCodexMcp } = require('./codex-mcp-registration') as typeof import('./codex-mcp-registration')
      return await registerCodexMcp({executable:process.execPath,adapter:mcpAdapter(),platform:process.platform},controller.signal)
    } catch { return 'failed' }
    finally { if (codexRegistration === controller) codexRegistration = undefined }
  })
  ipcMain.handle('pet:mcp-copy',event => {
    requireMcpSettings(event)
    if (mcpStatus !== 'ready') throw new Error('请先启用 MCP，等服务就绪。')
    const { codexMcpCommand } = require('./pets-mcp') as typeof import('./pets-mcp')
    clipboard.writeText(codexMcpCommand(process.execPath,mcpAdapter(),process.platform))
  })
  ipcMain.on('pet:mcp-close', event => { if (fromWindow(event,mcpSettings)) mcpSettings?.close() })
  syncDesktopMcp()

  const timer = setInterval(checkReminders, 5_000)
  const sessionVerifyTimer = setInterval(() => { void session.verify() }, 60_000)
  powerMonitor.on('suspend', () => {
    chatSleeping = true
    closeVisitor()
    chat.pause()
    textNudge.clear()
    receivedHearts.clear()
    receivedConfirmations.clear()
    clearTimeout(incomingAction?.timer)
    incomingAction = undefined
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].fromChat) queue.splice(i, 1)
    if (drag?.notice?.fromChat) drag.notice = undefined
    if (active?.fromChat) dismiss()
  })
  if (process.platform === 'darwin') powerMonitor.on('shutdown', () => lifecycle.stop('shutdown'))
  if (process.platform === 'win32') {
    pet.on('query-session-end', () => lifecycle.stop('shutdown'))
    pet.on('session-end', () => lifecycle.stop('shutdown'))
  }
  screen.on('display-removed', closeVisitor)
  screen.on('display-metrics-changed', closeVisitor)
  const randomWarmTimer = setInterval(warmRandomActions, 2 * 60_000)
  powerMonitor.on('resume', () => {
    if (chatSleeping) socialNotificationFloor = Date.now()
    chatSleeping = false
    warmRandomActions()
    void session.verify()
    checkReminders()
    chat.resume()
  })
  // 系统手动改钟后立即检查。周期检查也覆盖时区变化及错过的事件。
  if (process.platform === 'win32') pet.hookWindowMessage(0x001e, checkReminders)
  void session.verify()
  checkReminders()
  chat.resume()
  app.on('before-quit', () => {
    quitting = true
    clearInterval(randomWarmTimer)
    syncDesktopMcp()
    lifecycle.stop('quit')
    closeVisitor()
    clearTimeout(incomingAction?.timer)
    incomingAction = undefined
    receivedHearts.clear()
    receivedConfirmations.clear()
    officialScope.abort()
    roleCheck?.finish(false)
    if (!pet.isDestroyed()) {
      const { x, y } = pet.getBounds()
      state.position = { x, y }
      save()
    }
    updates.dispose()
    desktopFeedback.dispose()
    desktopToast?.window.destroy()
    loginRequest?.abort()
    session.dispose()
    chat.pause()
    stopWatchingTyping()
    clearInterval(timer)
    clearInterval(sessionVerifyTimer)
    clearTimeout(dismissTimer)
  })
}

function fit(bounds: Rectangle, area: Rectangle): Point {
  return {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height)),
  }
}
