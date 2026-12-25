(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GomokuCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const SIZE = 15;
  const LETTERS = 'ABCDEFGHJKLMNOP'; // 跳过 I，避免与 1 混淆
  const DIRECTIONS = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];

  function createBoard() {
    return Array(SIZE * SIZE).fill(0);
  }

  function inBounds(r, c) {
    return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
  }

  function checkWin(board, r, c, color) {
    if (!inBounds(r, c)) return null;
    for (const [dr, dc] of DIRECTIONS) {
      const line = [[r, c]];
      for (let step = 1; step < SIZE; step++) {
        const nr = r + dr * step;
        const nc = c + dc * step;
        if (!inBounds(nr, nc) || board[nr * SIZE + nc] !== color) break;
        line.push([nr, nc]);
      }
      for (let step = 1; step < SIZE; step++) {
        const nr = r - dr * step;
        const nc = c - dc * step;
        if (!inBounds(nr, nc) || board[nr * SIZE + nc] !== color) break;
        line.unshift([nr, nc]);
      }
      if (line.length >= 5) return line;
    }
    return null;
  }

  function isFull(board) {
    return board.every((cell) => cell !== 0);
  }

  function coordLabel(r, c) {
    return `${LETTERS[c]}${r + 1}`;
  }

  function parseRoomCode(input) {
    if (!input) return '';
    const raw = String(input).trim();
    try {
      const url = new URL(raw);
      const fromQuery = url.searchParams.get('room');
      if (fromQuery) return normalizeCode(fromQuery);
    } catch (_) {}
    const match = raw.match(/[?&]room=([A-Za-z0-9]{4,8})/i);
    if (match) return normalizeCode(match[1]);
    return normalizeCode(raw);
  }

  function normalizeCode(value) {
    return String(value || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6);
  }

  return { SIZE, LETTERS, DIRECTIONS, createBoard, inBounds, checkWin, isFull, coordLabel, parseRoomCode };
});
