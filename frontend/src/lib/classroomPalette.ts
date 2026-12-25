/**
 * 校园黑板与 Q 版老师小人专用色板（仅由懒加载模块 Stage / DynamicBoard / TutorAvatar 引用，
 * 严禁被首屏入口 App.tsx 引用，确保首屏 JS 零膨胀；色值与 styles/tokens.css 严格一致）。
 */

export const CHALKBOARD_COLORS = {
  chalkboardBase: 'rgb(19, 37, 32)',
  chalkboardDeep: 'rgb(12, 24, 21)',
  chalkboardGlow: 'rgb(27, 54, 46)',
  chalkboardWell: 'rgb(9, 20, 17)',
  walnutLight: 'rgb(122, 84, 56)',
  walnutMid: 'rgb(79, 51, 32)',
  walnutEdge: 'rgb(58, 36, 22)',
  walnutDark: 'rgb(38, 22, 13)',
  chalkWhite: 'rgb(243, 245, 238)',
  chalkGold: 'rgb(247, 213, 126)',
  chalkGoldSoft: 'rgba(247, 213, 126, 0.18)',
  chalkMint: 'rgb(124, 229, 197)',
  chalkMintSoft: 'rgba(124, 229, 197, 0.14)',
  chalkCoral: 'rgb(255, 158, 148)',
  chalkCoralSoft: 'rgba(255, 158, 148, 0.15)',
  chalkSky: 'rgb(157, 214, 255)',
  chalkMuted: 'rgb(178, 196, 188)',
  chalkLine: 'rgba(243, 245, 238, 0.14)',
} as const

export const CHIBI_TEACHER_COLORS = {
  hairDark: 'rgb(30, 26, 34)',
  hairMid: 'rgb(48, 41, 53)',
  hairHighlight: 'rgb(78, 67, 84)',
  skinBase: 'rgb(253, 228, 210)',
  skinShade: 'rgb(241, 198, 174)',
  blush: 'rgb(245, 165, 165)',
  eyeInk: 'rgb(31, 27, 36)',
  lipWarm: 'rgb(217, 123, 125)',
  glassesGold: 'rgb(232, 197, 110)',
  glassesTint: 'rgba(255, 250, 235, 0.22)',
  shirtWhite: 'rgb(247, 248, 250)',
  shirtShadow: 'rgb(215, 224, 228)',
  collarLine: 'rgb(184, 198, 205)',
  chalkStick: 'rgb(248, 249, 244)',
  chalkTipGlow: 'rgb(247, 213, 126)',
  eraserWood: 'rgb(142, 98, 64)',
  eraserFelt: 'rgb(46, 52, 54)',
} as const
