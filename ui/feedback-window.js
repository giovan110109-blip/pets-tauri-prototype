window.pet.onUpdatePrompt(async ({ title, message, detail, type, confirmLabel }) => {
  const accepted = await petFeedback.confirm({
    title, message, detail, confirmLabel: type === 'question' ? confirmLabel : undefined,
  })
  window.pet.resolveUpdatePrompt(accepted)
})

window.pet.onDesktopToast((message, variant) => petFeedback.toast(message, variant))
