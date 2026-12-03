'use strict'
// Legacy 阿强 timing and sprite sources shared by desktop and action preview.
globalThis.petMotionData = (() => {
  const think = { row: 7, frames: [0, 1, 2, 3, 3, 3, 4, 5], delay: 200 }
  const typingMotion = {
    row: 0,
    frames: [0, 1, 2, 1, 2, 0, 1, 2, 1, 2, 0, 3],
    delay: [95, 145, 145, 145, 145, 90, 145, 145, 145, 145, 120, 480],
    loop: true,
  }
  const motions = {
    idle: { row: 0, frames: [0, 1, 2, 3, 4, 5], delay: 240, loop: true },
    runRight: { row: 1, frames: [0, 1, 2, 3, 4, 5, 6, 7], delay: 75, loop: true },
    runLeft: { row: 2, frames: [0, 1, 2, 3, 4, 5, 6, 7], delay: 75, loop: true },
    // 第 1、2 帧是抬手后的两个摆手姿势，第 3 帧换了另一只手。
    wave: { row: 3, frames: [0, 1, 2, 1, 2, 1, 2, 1, 0], delay: 145 },
    jump: { row: 4, frames: [0, 1, 2, 3, 4], delay: 115 },
    think,
    // 键盘素材加载前仍可播放原来的思考姿势。
    typing: { row: think.row, frames: [2, 3], delay: 600, loop: true },
    lookAround: { row: 8, frames: [0, 1, 2, 3, 4, 5], delay: 170 },
  }
  const reminderMotions = {
    lunch: { row: 0, frames: [0, 1, 2, 3, 4, 5], delay: [350, 350, 380, 560, 500, 360] },
    'end-of-day': { row: 1, frames: [0, 1, 2, 3, 4, 3, 4, 3, 5], delay: [380, 320, 240, 180, 180, 180, 180, 180, 500] },
    water: { row: 2, frames: [0, 1, 2, 3, 4, 5, 6, 7], delay: [220, 300, 220, 550, 270, 550, 360, 440] },
    stretch: { row: 3, frames: [0, 1, 2, 3, 2, 4, 5], delay: [230, 300, 350, 720, 240, 400, 360] },
    'look-away': { row: 4, frames: [0, 1, 2, 3, 4, 5], delay: [300, 420, 650, 650, 320, 380] },
  }
  const reactionMotions = {
    missYou: { row: 0, frames: [0, 1, 2, 1, 0], delay: [150, 230, 770, 220, 120] },
    loveYou: { row: 1, frames: [0, 1, 2, 1, 0], delay: [150, 230, 840, 180, 110] },
    hug: { row: 2, frames: [0, 1, 2, 1, 0], delay: [135, 185, 760, 175, 130] },
    cheer: { row: 3, frames: [0, 1, 2, 1, 2], delay: [150, 210, 125, 500, 130] },
    shy: { row: 4, frames: [0, 1, 2, 0], delay: [180, 370, 800, 160] },
  }
  return { motions, reminderMotions, reactionMotions, typingMotion }
})()
