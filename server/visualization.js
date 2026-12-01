function tilesFromSchedule(events, durationUs) {
  const active = new Map();
  const tiles = [];

  function release(note, strike, end) {
    if (end <= strike.start) return;
    tiles.push({ note, startMs: strike.start / 1000, endMs: end / 1000, velocity: strike.velocity, track: 0 });
  }

  for (const [at, note, velocity] of events) {
    if (velocity > 0) {
      const lane = active.get(note) ?? { strikes: [], next: 0 };
      lane.strikes.push({ start: at, velocity });
      active.set(note, lane);
    } else {
      const lane = active.get(note);
      if (!lane) continue;
      release(note, lane.strikes[lane.next++], at);
      if (lane.next === lane.strikes.length) active.delete(note);
    }
  }
  for (const [note, lane] of active) {
    for (let i = lane.next; i < lane.strikes.length; i++) release(note, lane.strikes[i], durationUs);
  }
  return tiles;
}

module.exports = { tilesFromSchedule };
