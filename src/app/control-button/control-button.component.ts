import { Component, EventEmitter, Input, Output } from '@angular/core';

@Component({
  selector: 'cad-control-button',
  standalone: true,
  host: {
    '[class.full-width]': 'fullWidth',
  },
  templateUrl: './control-button.component.html',
  styleUrl: './control-button.component.css',
})
export class ControlButtonComponent {
  @Input({ required: true }) id!: string;
  @Input() variant: 'primary' | 'ghost' | 'danger' = 'ghost';
  @Input() disabled = false;
  @Input() fullWidth = false;

  @Output() readonly clicked = new EventEmitter<void>();
}
