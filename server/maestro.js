const fs = require('node:fs/promises');
const path = require('node:path');
const { NotFoundException } = require('@nestjs/common');

const MAESTRO_VERSION = 'maestro-v3.0.0';
const MAESTRO_ATTRIBUTION = {
  dataset: 'MAESTRO v3.0.0',
  attribution: 'Google LLC and the International Piano-e-Competition',
  url: 'https://magenta.withgoogle.com/datasets/maestro',
  license: 'CC BY-NC-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
};

function isMidiFilename(filename) {
  return typeof filename === 'string' && /^\d{4}\/[A-Za-z0-9_ .-]+\.midi?$/i.test(filename);
}

async function readMaestro(directory) {
  let contents;
  try {
    contents = await fs.readFile(path.join(directory, MAESTRO_VERSION + '.json'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const data = JSON.parse(contents);
  const columns = ['canonical_title', 'canonical_composer', 'midi_filename', 'year', 'duration'];
  const records = Array.isArray(data) ? data : Object.keys(data.midi_filename ?? {}).map(index =>
    Object.fromEntries(columns.map(column => [column, data[column]?.[index]])));
  if (!records.length) throw new Error('MAESTRO metadata has no performances');

  const filenames = new Set();
  const entries = records.map(record => {
    const { canonical_title: title, canonical_composer: composer, midi_filename: file,
      year, duration } = record ?? {};
    if (typeof title !== 'string' || !title.trim() || typeof composer !== 'string' || !composer.trim() ||
        !isMidiFilename(file) || filenames.has(file) || !Number.isInteger(year) ||
        !Number.isFinite(duration) || duration <= 0) {
      throw new Error('Invalid or duplicate MAESTRO performance: ' + file);
    }
    filenames.add(file);
    return { title: title.trim(), composer: composer.trim(), file, year, duration };
  });
  return entries.sort((a, b) => a.composer.localeCompare(b.composer, 'en') ||
    a.title.localeCompare(b.title, 'en') || a.year - b.year || a.file.localeCompare(b.file, 'en'));
}

async function maestroPath(directory, filename) {
  if (!isMidiFilename(filename)) throw new NotFoundException('Catalog MIDI unavailable');
  try {
    const base = await fs.realpath(directory);
    const selected = await fs.realpath(path.join(base, filename));
    const relative = path.relative(base, selected);
    if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new NotFoundException('Catalog MIDI unavailable');
    }
    return selected;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      throw new NotFoundException('Catalog MIDI unavailable');
    }
    throw error;
  }
}

module.exports = { MAESTRO_VERSION, MAESTRO_ATTRIBUTION, readMaestro, maestroPath };
