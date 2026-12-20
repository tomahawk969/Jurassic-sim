// Search a local grid only after the normal steering fails to close the distance.
// Edges are rechecked by terrain steering at the actual stride length.
type Point = { x: number; z: number };
const radius = 15,
  side = 2 * radius + 1,
  center = radius * side + radius,
  spacing = 2.5;
export function detour(
  start: Point,
  target: Point,
  passable: (x: number, z: number) => boolean,
): Point[] {
  const prev = new Int16Array(side * side).fill(-1);
  const queue = new Int16Array(side * side);
  queue[0] = center;
  prev[center] = center;
  let tail = 1,
    best = center;
  const xAt = (i: number) => start.x + ((i % side) - radius) * spacing;
  const zAt = (i: number) => start.z + (Math.floor(i / side) - radius) * spacing;
  let score = Math.hypot(start.x - target.x, start.z - target.z);
  for (let head = 0; head < tail && score > spacing; head++) {
    const i = queue[head];
    for (const offset of [1, -1, side, -side, side - 1, side + 1, -side - 1, 1 - side]) {
      const j = i + offset;
      if (j < 0 || j >= prev.length || prev[j] !== -1 || Math.abs((i % side) - (j % side)) > 1)
        continue;
      const x = xAt(j),
        z = zAt(j);
      if (!passable(x, z)) {
        prev[j] = -2;
        continue;
      }
      prev[j] = i;
      queue[tail++] = j;
      const dist = Math.hypot(x - target.x, z - target.z);
      if (dist < score) {
        score = dist;
        best = j;
      }
    }
  }
  const path: Point[] = [];
  for (let i = best; i !== center; i = prev[i]) path.push({ x: xAt(i), z: zAt(i) });
  return path.reverse();
}
