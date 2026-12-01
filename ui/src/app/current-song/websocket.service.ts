import { Injectable } from '@angular/core';
import { Socket } from 'ngx-socket-io';

@Injectable({ providedIn: 'root' })
export class WebsocketService {
  constructor(private socket: Socket) {}

  emit(event: string, data?: unknown) {
    if (this.socket.ioSocket.connected) this.socket.emit(event, data);
  }

  fromEvent<T>(event: string) {
    return this.socket.fromEvent<T>(event);
  }
}
