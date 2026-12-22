import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { WebsocketService } from '../current-song/websocket.service';
import { PlaylistsComponent } from './playlists.component';

describe('PlaylistsComponent', () => {
  it('creates, plays, edits and deletes a playlist from the browser controls', async () => {
    const playRequested = jasmine.createSpy('playRequested');
    await TestBed.configureTestingModule({
      imports: [PlaylistsComponent],
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: WebsocketService, useValue: { fromEvent: () => EMPTY } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(PlaylistsComponent);
    fixture.componentInstance.playRequested.subscribe(playRequested);
    fixture.componentRef.setInput('songs', [
      { id: 1, title: 'One', composer: 'Test', category: 'Test', midiPath: 'one.mid' },
      { id: 2, title: 'Two', composer: 'Test', category: 'Test', midiPath: 'two.mid' },
    ]);
    fixture.componentRef.setInput('deviceConnected', true);
    const http = TestBed.inject(HttpTestingController);
    const request = (method = 'GET', path = '') => http.expectOne(
      req => req.method === method && req.url.endsWith('/api/playlists' + path),
    );
    const element: HTMLElement = fixture.nativeElement;
    const click = (text: string) => {
      const button = Array.from(element.querySelectorAll('button')).find(item => item.textContent?.trim() === text);
      expect(button).withContext(text).toBeDefined();
      button!.click();
      fixture.detectChanges();
    };
    const changeName = async (name: string) => {
      await fixture.whenStable();
      const field = element.querySelector<HTMLInputElement>('#playlist-name')!;
      field.value = name;
      field.dispatchEvent(new Event('input'));
    };

    fixture.detectChanges();
    request().flush([]);
    element.querySelector('details')!.open = true;
    click('New playlist');
    await changeName('Evening');
    const song = element.querySelector<HTMLSelectElement>('#playlist-add-song')!;
    song.value = '1';
    click('Add');
    song.value = '2';
    click('Add');
    element.querySelector<HTMLButtonElement>('[aria-label="Move Two up"]')!.click();
    fixture.detectChanges();
    click('Save playlist');

    const created = { id: 7, name: 'Evening', songIds: [2, 1] };
    const create = request('POST');
    expect(create.request.body).toEqual({ name: created.name, songIds: created.songIds });
    create.flush(created);
    request().flush([created]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(element.querySelector<HTMLSelectElement>('#playlist-selection')!.selectedOptions[0].textContent)
      .toBe('Evening');
    expect(Array.from(element.querySelectorAll('ol li')).map(li => li.textContent?.trim())).toEqual(['Two', 'One']);

    for (const checkbox of element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) checkbox.click();
    click('Play playlist');
    expect(playRequested).toHaveBeenCalledOnceWith({ id: 7, shuffle: true, loop: true });

    click('Edit playlist');
    await changeName('Late set');
    element.querySelector<HTMLButtonElement>('[aria-label="Remove One"]')!.click();
    fixture.detectChanges();
    click('Save playlist');
    const updated = { id: 7, name: 'Late set', songIds: [2] };
    const edit = request('PATCH', '/7');
    expect(edit.request.body).toEqual({ name: updated.name, songIds: updated.songIds });
    edit.flush(updated);
    request().flush([updated]);
    fixture.detectChanges();

    const confirm = spyOn(window, 'confirm').and.returnValue(false);
    click('Delete playlist');
    http.expectNone(req => req.method === 'DELETE');
    confirm.and.returnValue(true);
    click('Delete playlist');
    request('DELETE', '/7').flush(updated);
    request().flush([]);
    fixture.detectChanges();
    expect(element.querySelector('#playlist-selection')).toBeNull();
    http.verify();
  });
});
