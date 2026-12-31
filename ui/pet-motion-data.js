'use strict'
// Legacy 阿强 timing and sprite sources shared by desktop and action preview.
globalThis.petMotionData = (() => {
  const think = { row: 7, frames: [0, 1, 2, 3, 3, 3, 4, 5], delay: [100,135,165,200,200,465,145,190], offsets: [[-1,-1],[-3,-1],[-2,-1],[-3,-1],[-3,-1],[-1,-1]] }
  const typingMotion = {
    row: 0,
    frames: [0, 1, 2, 1, 2, 0, 1, 2, 1, 2, 0, 3],
    delay: [95, 145, 145, 145, 145, 90, 145, 145, 145, 145, 120, 480],
    loop: true,
  }
  const motions = {
    idle: { row: 0, frames: [0, 1, 2, 3, 4, 5], delay: [600,65,55,85,60,115], loop: true },
    runRight: { row: 1, frames: [0, 1, 2, 3, 4, 5, 6, 7], delay: 75, loop: true },
    runLeft: { row: 2, frames: [0, 1, 2, 3, 4, 5, 6, 7], delay: 75, loop: true },
    // 第 1、2 帧是抬手后的两个摆手姿势，第 3 帧换了另一只手。
    wave: { row: 3, frames: [0, 1, 2, 1, 2, 1, 2, 1, 0], delay: [95,115,165,125,170,125,165,135,210], offsets: [[-1,-1],[7,-1],[5,-1]] },
    jump: { row: 4, frames: [0, 1, 3, 2, 3, 4], delay: [65,95,60,135,75,145], offsets: [[-1,-1],[-1,0],[-1,-1],[-1,-1],[-1,-1]] },
    think,
    // 键盘素材加载前仍可播放原来的思考姿势。
    typing: { row: think.row, frames: [2, 3], delay: 600, loop: true },
    lookAround: { row: 8, frames: [0, 1, 2, 3, 4, 5], delay: [90,135,175,320,140,160], offsets: [[-1,-1],[-1,-1],[-4,-1],[-6,-1],[-3,-1],[-1,-1]] },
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
