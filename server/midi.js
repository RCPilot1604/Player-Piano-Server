const { parseMidi } = require('midi-file');

const DEFAULT_TEMPO = 500_000;
const MAX_SCORE_US = 24 * 60 * 60 * 1_000_000;
const DEFAULT_PADDING_US = 2_000_000;

function viewportPadding(value = DEFAULT_PADDING_US) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 30_000_000) {
    throw new Error('Invalid piano roll viewport duration');
  }
  return value;
}

// MIDI tracks and channels can layer the same pitch, but the piano has one
// actuator per pitch. Collapse simultaneous voices before they reach its
// single-key scheduler. A release and strike at the same instant remains a
// retrigger, even when another voice is sustaining that key.
function sanitizeNotes(events, releaseAtUs) {
  const groups = new Map();
  for (const [at, note, velocity] of events) {
    const key = `${at}:${note}`;
    let group = groups.get(key);
    if (!group) {
      group = { at, note, on: 0, off: 0, velocity: 0 };
      groups.set(key, group);
    }
    if (velocity > 0) {
      group.on++;
      group.velocity = Math.max(group.velocity, velocity);
    } else group.off++;
  }

  const active = new Map();
  const result = [];
  for (const { at, note, on, off, velocity } of groups.values()) {
    const before = active.get(note) ?? 0;
    const after = at === releaseAtUs ? 0 : Math.max(0, before + on - off);
    if (before && (!after || (on && off))) result.push([at, note, 0]);
    if (after && (!before || (on && off))) result.push([at, note, velocity]);
    if (after) active.set(note, after);
    else active.delete(note);
  }
  if (releaseAtUs !== undefined) {
    for (const note of active.keys()) result.push([releaseAtUs, note, 0]);
  }
  return result;
}

function readTimeline(bytes, paddingUs = 0) {
  // Validate chunk boundaries before passing untrusted lengths to the parser.
  if (bytes.length < 14 || bytes.toString('ascii', 0, 4) !== 'MThd' || bytes.readUInt32BE(4) !== 6) {
    throw new Error('Expected a Standard MIDI File header');
  }
  const format = bytes.readUInt16BE(8);
  const trackCount = bytes.readUInt16BE(10);
  const division = bytes.readUInt16BE(12);
  if (format > 1 || !division || division & 0x8000 || !trackCount || (format === 0 && trackCount !== 1)) {
    throw new Error('Expected MIDI format 0 or 1 with ticks per quarter note');
  }
  let offset = 14;
  for (let track = 0; track < trackCount; track++) {
    if (offset + 8 > bytes.length || bytes.toString('ascii', offset, offset + 4) !== 'MTrk') {
      throw new Error('Missing MIDI track');
    }
    offset += 8 + bytes.readUInt32BE(offset + 4);
    if (offset > bytes.length) throw new Error('Truncated MIDI track');
  }
  if (offset !== bytes.length) throw new Error('Unexpected data after MIDI tracks');

  const { tracks } = parseMidi(bytes);
  const ordered = [];
  const trackInfo = [];
  let endTick = 0;
  for (const [index, track] of tracks.entries()) {
    if (track.at(-1)?.type !== 'endOfTrack') throw new Error('Missing MIDI end-of-track event');
    let tick = 0;
    let name = '';
    let noteCount = 0;
    for (const event of track) {
      tick += event.deltaTime;
      if (!Number.isSafeInteger(tick) || event.deltaTime < 0) throw new Error('Invalid MIDI tick');
      if (event.type === 'trackName' && !name) name = event.text.trim().slice(0, 100);
      if (event.type === 'noteOn' && event.velocity > 0 && event.noteNumber >= 21 && event.noteNumber <= 108) noteCount++;
      if (event.type === 'setTempo' || event.type === 'noteOn' || event.type === 'noteOff') {
        ordered.push({ tick, event, index });
      }
    }
    trackInfo.push({ index, name: name || `Track ${index + 1}`, noteCount });
    endTick = Math.max(endTick, tick);
  }

  // Stable sort keeps events in their original order inside each track at a tie.
  ordered.sort((a, b) => a.tick - b.tick);
  let tempo = DEFAULT_TEMPO;
  let lastTick = 0;
  let numerator = 0n;
  const ticksPerBeat = BigInt(division);
  const events = [];
  const trackEvents = [];

  function advance(tick) {
    numerator += BigInt(tick - lastTick) * BigInt(tempo);
    lastTick = tick;
    const timeUs = Number(numerator / ticksPerBeat);
    if (timeUs > MAX_SCORE_US) throw new Error('MIDI duration exceeds 24 hours');
    return timeUs;
  }

  for (const { tick, event, index } of ordered) {
    const timeUs = advance(tick);
    if (event.type === 'setTempo') {
      if (event.microsecondsPerBeat < 1) throw new Error('Invalid MIDI tempo');
      tempo = event.microsecondsPerBeat;
    } else if (event.noteNumber >= 21 && event.noteNumber <= 108) {
      const noteEvent = [timeUs + paddingUs, event.noteNumber, event.type === 'noteOff' ? 0 : event.velocity];
      events.push(noteEvent);
      trackEvents.push([...noteEvent, index]);
    }
  }

  const contentEndUs = advance(endTick) + paddingUs;
  const durationUs = contentEndUs + paddingUs;
  if (durationUs > MAX_SCORE_US) throw new Error('MIDI duration with viewport padding exceeds 24 hours');
  return {
    events: sanitizeNotes(events, paddingUs ? contentEndUs : undefined),
    trackEvents, tracks: trackInfo, durationUs,
    ...(paddingUs ? { contentEndUs, paddingUs } : {}),
  };
}

module.exports = { readTimeline, sanitizeNotes, viewportPadding };
