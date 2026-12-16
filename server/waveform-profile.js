const FIRST_NOTE = 21;
const KEY_COUNT = 88;
const KNOTS = 9;
const POINT_BYTES = 5;
const KEY_BYTES = 3 + KNOTS * POINT_BYTES + 1 + POINT_BYTES;
const PROFILE_BYTES = 3 + KEY_COUNT * KEY_BYTES;

function validPoint(point) {
  return point && Number.isInteger(point.surgePwm) && point.surgePwm >= 0 && point.surgePwm <= 255 &&
    Number.isInteger(point.surgeMs) && point.surgeMs >= 1 && point.surgeMs <= 10 &&
    Number.isInteger(point.velocityPwm) && point.velocityPwm >= 0 && point.velocityPwm <= 140 &&
    Number.isInteger(point.velocityMs) && point.velocityMs >= 1 && point.velocityMs <= 50 &&
    Number.isInteger(point.holdPwm) && point.holdPwm >= 0 && point.holdPwm <= 127 &&
    point.surgeMs + point.velocityMs <= 60;
}

function validBounce(point) {
  return point && Number.isInteger(point.surgePwm) && point.surgePwm >= 0 && point.surgePwm <= 255 &&
    Number.isInteger(point.surgeMs) && point.surgeMs >= 1 && point.surgeMs <= 20 &&
    Number.isInteger(point.velocityPwm) && point.velocityPwm >= 0 && point.velocityPwm <= 140 &&
    Number.isInteger(point.velocityMs) && point.velocityMs >= 1 && point.velocityMs <= 10 &&
    point.surgeMs + point.velocityMs <= 30 && point.holdPwm === 0;
}

function encodeWaveformProfile(profile, limits = {}) {
  const packet = Buffer.alloc(PROFILE_BYTES);
  packet.set([2, 0, 140]);
  for (let note = FIRST_NOTE; note < FIRST_NOTE + KEY_COUNT; note++) {
    const key = profile?.keys?.[note];
    const offset = 3 + (note - FIRST_NOTE) * KEY_BYTES;
    const bound = limits[note];
    if (bound && (!Array.isArray(bound) || bound.length !== 2 ||
        !bound.every(value => Number.isInteger(value) && value >= 0 && value <= 127) ||
        bound[0] > bound[1])) throw new Error('Invalid velocity limits for MIDI note ' + note);
    packet[offset + 1] = bound ? bound[0] : 255;
    packet[offset + 2] = bound ? bound[1] : 255;
    if (!key) continue;
    if (key.points && (!Array.isArray(key.points) || key.points.length !== KNOTS || !key.points.every(validPoint))) {
      throw new Error('Invalid waveform for MIDI note ' + note);
    }
    if (key.points) {
      packet[offset] = 1;
      key.points.forEach((point, index) => packet.set([
        point.surgePwm, point.surgeMs, point.velocityPwm, point.velocityMs, point.holdPwm,
      ], offset + 3 + index * POINT_BYTES));
    }
    if (key.bounce) {
      if (!validBounce(key.bounce)) throw new Error('Invalid bounceback for MIDI note ' + note);
      packet[offset + 3 + KNOTS * POINT_BYTES] = 1;
      packet.set([key.bounce.surgePwm, key.bounce.surgeMs, key.bounce.velocityPwm,
        key.bounce.velocityMs, 0], offset + 4 + KNOTS * POINT_BYTES);
    }
  }
  return packet;
}

module.exports = { encodeWaveformProfile, validPoint, PROFILE_BYTES, KNOTS };
