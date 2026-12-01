import { ComponentFixture, TestBed } from '@angular/core/testing';

import { SongComponent } from './song.component';

describe('SongComponent', () => {
  let component: SongComponent;
  let fixture: ComponentFixture<SongComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SongComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SongComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('song', {
      id: 1, title: 'Fixture', composer: 'Test', category: 'Test', midiPath: './assets/midi/fixture.mid',
    });
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
