// 入门页的互动演示。每个局面和每一步都由 test/lessons.test.js 用真正的规则引擎检查。
//
// steps 依次进行；you 表示请读者自己走，其余由“下一步”按钮走。
// any 表示任何合法着法都算对，文字由 text(move) 给出。

/** 六种棋子：点出能走到的格子。 */
export const pieces = [
  { id: 'k', name: '王', square: 'd4', fen: '8/8/8/8/3K4/8/8/8 w - - 0 1', text: '横、竖、斜都能走，但一次只走一格。不能走到会被对方吃掉的格子上。' },
  { id: 'q', name: '后', square: 'd4', fen: '8/8/8/8/3Q4/8/8/8 w - - 0 1', text: '横、竖、斜都能走，想走多远走多远。最厉害的棋子。' },
  { id: 'r', name: '车', square: 'd4', fen: '8/8/8/8/3R4/8/8/8 w - - 0 1', text: '横着或竖着走，想走多远走多远。' },
  { id: 'b', name: '象', square: 'd4', fen: '8/8/8/8/3B4/8/8/8 w - - 0 1', text: '斜着走，想走多远走多远。所以一只象永远待在同一种颜色的格子上。' },
  { id: 'n', name: '马', square: 'd4', fen: '8/8/8/2ppp3/2pNp3/2ppp3/8/8 w - - 0 1', text: '走“日”字。它是唯一能跳过别人的棋子，四周围满了也照样跳出去。' },
  { id: 'p', name: '兵', square: 'd2', fen: '8/8/8/8/8/2p1p3/3P4/8 w - - 0 1', text: '往前走一格，第一次走可以走两格。吃子时改成斜着往前一格。只能前进，不能后退。' },
];

export const demos = {
  short: {
    title: '短易位',
    fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 5',
    start: '白王和右边的车之间已经空了。轮到你：点白王，再点它右边第二格（g1）。',
    steps: [{ move: 'e1g1', you: true, text: '完成！王走两格躲进角落，右边的车自动跳到了王的左边。这一步就把王藏好了，车也出来了。' }],
  },
  long: {
    title: '长易位',
    fen: 'r3kbnr/pppqpppp/2n1b3/3p4/3P4/2N1B3/PPPQPPPP/R3KBNR w KQkq - 6 5',
    start: '往左边也可以。点白王，再点它左边第二格（c1）。',
    steps: [{ move: 'e1c1', you: true, text: '完成！王还是走两格，左边的车跳到了王的右边。' }],
  },
  blocked: {
    title: '现在不能易位',
    fen: 'rn1qkbnr/ppp2ppp/3p4/4p3/2B1P3/5NPb/PPPP1P1P/RNBQK2R w KQkq - 1 5',
    from: 'e1',
    start: '右边的黑象（h3）斜着盯住了 f1，王要从那里经过，所以现在不能易位。点白王看看：它能往前走一格，但右边第二格（g1）没有圆点。',
    steps: [],
  },
  enPassant: {
    title: '吃过路兵',
    fen: 'rnbqkbnr/1ppppppp/p7/4P3/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2',
    start: '白兵已经走到了对方门口，看住了斜前方的 d6。黑兵如果只走一格到 d6，就会被吃掉。',
    steps: [
      { move: 'd7d5', text: '黑兵一下走了两格，想从白兵旁边溜过去。轮到你：点白兵（e5），再点它左上方的空格（d6）。' },
      { move: 'e5d6', you: true, text: '吃掉了！白兵走到黑兵“路过”的那一格，就当它只走了一格。' },
    ],
  },
  promotion: {
    title: '兵升变',
    fen: '8/4P1k1/8/8/8/8/5PPP/6K1 w - - 0 1',
    start: '白兵只差一步就到头了。点它，再点上面一格，然后挑一个棋子。',
    steps: [{ move: 'e7e8', you: true, text: '小兵变身了！就算原来的后还在，也可以再变一个后。一般都选后。' }],
  },
  check: {
    title: '被将军了',
    fen: 'R3r1k1/5ppp/8/8/8/8/3B1PPP/4K3 w - - 0 1',
    start: '黑车正对着你的王，这叫“将军”。你必须马上解决。有好几种办法，随便选一种试试，可以多试几次。',
    steps: [
      {
        any: true,
        you: true,
        text: (m) => (m.captured ? '第一种办法：把将军的棋子吃掉。' : m.piece === 'k' ? '第二种办法：王自己躲开。' : '第三种办法：派别的棋子挡在中间。') + '点“重来”试试其他办法。',
      },
    ],
  },
  mate: {
    title: '将死',
    fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1',
    start: '黑王被自己的三个兵堵在底线上。轮到你一步取胜：把车走到最上面一排（e8）。',
    steps: [{ move: 'e1e8', you: true, text: '将死，你赢了！黑王躲不开，没有棋子能挡，也吃不掉你的车。' }],
  },
  stalemate: {
    title: '逼和',
    fen: '7k/8/8/8/8/6Q1/8/K7 w - - 0 1',
    start: '白棋多一个后，眼看要赢了。看看走错一步会怎样。',
    steps: [{ move: 'g3g6', text: '坏了，和棋！黑王没有被将军，但它旁边每一格都被后看住了，一步也走不了。到手的胜利没了。' }],
  },
};
