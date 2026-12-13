// Denah kursi sesuai gambar denah studio (baris J..A, layar di depan / atas).
// Baris J–B: kursi 3–17. Baris A: kursi 1–18.
const ROWS = ['J', 'H', 'G', 'F', 'E', 'D', 'C', 'B', 'A'];
const COLUMNS = 18;

function seatsInRow(row) {
  const nums = [];
  const [from, to] = row === 'A' ? [1, 18] : [3, 17];
  for (let n = from; n <= to; n++) nums.push(n);
  return nums;
}

const ALL_SEATS = ROWS.flatMap(r => seatsInRow(r).map(n => r + n));
const SEAT_SET = new Set(ALL_SEATS);

module.exports = { ROWS, COLUMNS, seatsInRow, ALL_SEATS, SEAT_SET };
