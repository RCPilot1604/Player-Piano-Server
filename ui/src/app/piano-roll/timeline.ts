export interface Tile {
  note: number;
  startMs: number;
  endMs: number;
  velocity: number;
  track: number;
}

export interface VisualizationState {
  revision: string | null;
  timelineId?: string | null;
  paddingMs?: number;
  positionMs: number;
  durationMs: number;
  startMs: number;
  epoch: number;
  playing: boolean;
  throughMs?: number;
}

// Muted enamel colours sit comfortably against the walnut stage.
export const colors = ['#efb568', '#80b6a0', '#9ba9d3', '#d58f81', '#b9ad78', '#b69ac0',
  '#82b8bc', '#d6a780', '#8fb589', '#c99db0', '#a6a8ba', '#c1ae86'];

export function trackColor(index: number): string {
  if (index < colors.length) return colors[index];
  return `hsl(${(index * 137.508 + 35) % 360} 42% ${54 + index % 3 * 5}%)`;
}

export const keys = (() => {
  const layout = [];
  let whites = 0;
  for (let note = 21; note <= 108; note++) {
    const black = [1, 3, 6, 8, 10].includes(note % 12);
    layout.push({ note, black, left: black ? whites - 0.31 : whites, width: black ? 0.62 : 1 });
    if (!black) whites++;
  }
  return layout.map(key => ({ ...key, left: key.left / whites, width: key.width / whites }));
})();

export function validTile(tile: Tile, durationMs: number): boolean {
  return !!tile && Number.isInteger(tile.note) && tile.note >= 21 && tile.note <= 108 &&
    Number.isFinite(tile.startMs) && Number.isFinite(tile.endMs) && tile.startMs >= 0 &&
    tile.endMs > tile.startMs && tile.endMs <= durationMs &&
    Number.isInteger(tile.velocity) && tile.velocity >= 1 && tile.velocity <= 127 &&
    Number.isInteger(tile.track) && tile.track >= 0;
}

export class TileIndex {
  private lanes = keys.map(() => ({ tiles: [] as Tile[], ends: [] as number[] }));

  constructor(tiles: Tile[] = [], durationMs = Infinity) {
    for (const tile of tiles) {
      if (validTile(tile, durationMs)) this.lanes[tile.note - 21].tiles.push(tile);
    }
    for (const lane of this.lanes) {
      lane.tiles.sort((left, right) => left.startMs - right.startMs);
      let end = 0;
      lane.ends = lane.tiles.map(tile => end = Math.max(end, tile.endMs));
    }
  }

  visit(index: number, position: number, horizon: number, callback: (tile: Tile) => void) {
    const { ends, tiles } = this.lanes[index];
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ends[mid] <= position) lo = mid + 1;
      else hi = mid;
    }
    for (let at = lo; at < tiles.length && tiles[at].startMs <= horizon; at++) {
      if (tiles[at].endMs > position) callback(tiles[at]);
    }
  }
}

export class PlaybackClock {
  private state: VisualizationState | null = null;
  private receivedAt = 0;
  private position = 0;
  private rate = 1;

  update(state: VisualizationState | null, now: number) {
    const previous = this.state;
    const before = this.at(now);
    const continuous = previous?.playing && state?.playing &&
      previous.revision === state.revision && previous.epoch === state.epoch;
    const reported = state?.positionMs ?? 0;
    this.position = continuous ? before : reported;
    this.rate = continuous ? 1 + Math.max(-0.25, Math.min(0.5, (reported - before) / 250)) : 1;
    this.state = state;
    this.receivedAt = now;
  }

  at(now: number): number {
    if (!this.state) return 0;
    if (!this.state.playing) return this.position;
    return Math.min(this.limit(), this.position + Math.max(0, now - this.receivedAt) * this.rate);
  }

  advancing(now: number): boolean {
    return !!this.state?.playing && this.at(now) < this.limit();
  }

  private limit(): number {
    const state = this.state!;
    const through = state.throughMs ?? state.positionMs + 750;
    return Math.min(state.durationMs, Math.max(this.position, Math.min(through, state.positionMs + 1500)));
  }
}
