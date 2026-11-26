// 依照顯示順序排列。answer 從 0 開始（0 = A、1 = B、2 = C、3 = D）。
export const questions = [
  {
    text: '下列哪一種動物是哺乳類？',
    options: [
      { image: '/images/questions/macaw.jpg', alt: '停在枝頭的金剛鸚鵡' },
      { image: '/images/questions/red-fox.jpg', alt: '坐著的赤狐' },
      { image: '/images/questions/koi.jpg', alt: '紅白相間的錦鯉' },
      { image: '/images/questions/monarch.jpg', alt: '展開橘黑色翅膀的帝王蝶' },
    ],
    answer: 1,
  },
  { text: '哪一顆行星最靠近太陽？', options: ['金星', '火星', '地球', '水星'], answer: 3 },
  { text: '有頭、有尾，卻沒有身體的是什麼？', options: ['硬幣', '鉛筆', '風箏', '時鐘'], answer: 0 },
  {
    text: '下列哪一種動物有三顆心臟？',
    options: [
      { image: '/images/questions/blue-crab.jpg', alt: '伸出一對藍色螯的藍蟹' },
      { image: '/images/questions/koi.jpg', alt: '紅白相間的錦鯉' },
      { image: '/images/questions/octopus.jpg', alt: '伸展腕足的章魚' },
      { image: '/images/questions/macaw.jpg', alt: '停在枝頭的金剛鸚鵡' },
    ],
    answer: 2,
  },
  { text: '什麼東西明明是你的，卻常常是別人在用？', options: ['你的手機', '你的鞋子', '你的鑰匙', '你的名字'], answer: 3 },
  { text: '臺灣的最高峰是哪一座山？', options: ['雪山', '玉山', '合歡山', '阿里山'], answer: 1 },
  { text: '什麼東西挖得越多，就變得越大？', options: ['洞', '石頭', '鏟子', '沙堆'], answer: 0 },
  {
    text: '哪一種動物的成長過程會經過蛹的階段？',
    options: [
      { text: '赤狐', image: '/images/questions/red-fox.jpg' },
      { text: '帝王蝶', image: '/images/questions/monarch.jpg' },
      { text: '藍蟹', image: '/images/questions/blue-crab.jpg' },
      { text: '金剛鸚鵡', image: '/images/questions/macaw.jpg' },
    ],
    answer: 1,
  },
  { text: '什麼東西有很多牙齒，卻從來不會咬人？', options: ['獅子', '鯊魚', '老虎', '梳子'], answer: 3 },
  { text: '一打雞蛋有幾顆？', options: ['10 顆', '12 顆', '6 顆', '24 顆'], answer: 1 },
];
