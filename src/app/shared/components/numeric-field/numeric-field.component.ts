import { Component, EventEmitter, Input, Output } from '@angular/core';

@Component({
  selector: 'cad-numeric-field',
  standalone: true,
  templateUrl: './numeric-field.component.html',
  styleUrl: './numeric-field.component.css',
})
export class NumericFieldComponent {
  @Input({ required: true }) id!: string;
  @Input({ required: true }) label!: string;
  @Input({ required: true }) value!: number;
  @Input() min?: number;
  @Input() max?: number;
  @Input() step = 1;
  @Input() disabled = false;
  @Input() required = false;
  @Input() layout: 'horizontal' | 'vertical' = 'horizontal';

  @Output() readonly valueChange = new EventEmitter<number>();
  @Output() readonly inputChange = new EventEmitter<Event>();

  onChange(event: Event): void {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) return;
    this.inputChange.emit(event);
    this.valueChange.emit(Number(input.value));
  }
}
