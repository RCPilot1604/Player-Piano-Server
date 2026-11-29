import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { serverUrl } from './server-url';

@Injectable({
  providedIn: 'root'
})
export class CategoryService {
  private apiUrl = `${serverUrl('http')}/api/categories`;

  constructor(private http: HttpClient) {}

  getCategories(): Observable<string[]> {
    return this.http.get<string[]>(this.apiUrl);
  }

  addCategory(name: string): Observable<void> {
    return this.http.post<void>(this.apiUrl, { name });
  }
}
