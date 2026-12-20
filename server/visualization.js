function tilesFromSchedule(events, durationUs) {
  const active = new Map();
  const tiles = [];

  function release(note, track, strike, end) {
    if (end <= strike.start) return;
    tiles.push({ note, startMs: strike.start / 1000, endMs: end / 1000, velocity: strike.velocity, track });
  }

  for (const [at, note, velocity, track = 0] of events) {
    const key = `${track}:${note}`;
    if (velocity > 0) {
      const lane = active.get(key) ?? { strikes: [], next: 0, note, track };
      lane.strikes.push({ start: at, velocity });
      active.set(key, lane);
    } else {
      const lane = active.get(key);
      if (!lane) continue;
      release(note, track, lane.strikes[lane.next++], at);
      if (lane.next === lane.strikes.length) active.delete(key);
    }
  }
  for (const lane of active.values()) {
    for (let i = lane.next; i < lane.strikes.length; i++) release(lane.note, lane.track, lane.strikes[i], durationUs);
  }
  return tiles;
}

module.exports = { tilesFromSchedule };
