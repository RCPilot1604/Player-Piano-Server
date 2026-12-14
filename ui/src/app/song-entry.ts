export interface SongEntry {
    id: number,
    category: string,
    title: string,
    composer: string,
    midiPath: string,
    catalog?: { dataset: string; attribution: string; url: string; license: string; licenseUrl: string; year: number },
}
