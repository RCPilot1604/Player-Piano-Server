import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { io } from 'socket.io-client';
import { serverUrl } from '../server-url';

@Injectable({ providedIn: 'root' })
export class WebsocketService {
  private readonly socket = io(serverUrl('socket'), { transports: ['websocket'] });

  emit(event: string, data?: unknown) {
    if (this.socket.connected) this.socket.emit(event, data);
  }

  fromEvent<T>(event: string) {
    return new Observable<T>((subscriber) => {
      const listener = (data: T) => subscriber.next(data);
      this.socket.on(event, listener);
      return () => this.socket.off(event, listener);
    });
  }
}
