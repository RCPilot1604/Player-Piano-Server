import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { map } from 'rxjs/operators';
import { SongEntry } from './song-entry';
import { serverUrl } from './server-url';

@Injectable({
  providedIn: 'root'
})
export class SongsService {
  host = `${serverUrl('http')}/api/crud`;
  constructor(private http: HttpClient) { }
  getSong() {
    return this.http.get<SongEntry[]>(this.host).pipe(map((res) => res));
  }
  addSong(formData: FormData) {
    return this.http.post(this.host, formData);
  }
  deleteSong(id: number) {
    return this.http.delete(`${this.host}/${id}`);
  }
  updateSong(id: number, details: Pick<SongEntry, 'title' | 'composer' | 'category'>) {
    return this.http.patch<SongEntry>(`${this.host}/${id}`, details);
  }
  midiUrl(id: number) {
    return `${this.host}/${id}/midi`;
  }
}
