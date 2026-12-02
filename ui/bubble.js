const title = document.querySelector('#title')
const body = document.querySelector('#body')
const time = document.querySelector('#time')
const bubble = document.querySelector('.bubble')

window.pet.onReminder((reminder) => {
  title.textContent = reminder.title
  body.textContent = reminder.body
  time.textContent = reminder.time
  time.dateTime = reminder.time
  window.pet.resizeBubble(Math.ceil(bubble.getBoundingClientRect().bottom + 10))
})

document.querySelector('button').addEventListener('click', () => window.pet.dismiss())
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.pet.dismiss()
})
