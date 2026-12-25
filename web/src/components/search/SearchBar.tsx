/* SearchBar.tsx — SearchField: one pill with the magnifier as the
 * submit button on the left, the text in the middle, and a clear (×) on the
 * right that appears once there is something to clear. Return submits too. */

import { createEffect, on, onMount, Show, type JSX } from 'solid-js';
import { X } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { SearchIcon } from '@/components/icons/NavIcons';

export function SearchBar(props: {
  value: string;
  onInput: (text: string) => void;
  onSubmit: (text: string) => void;
  onClear: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onFocusChange?: (focused: boolean) => void;
  dropdown?: JSX.Element;
  autofocus?: boolean;
}) {
  let input!: HTMLInputElement;
  let wrapRef!: HTMLDivElement;
  onMount(() => {
    if (props.autofocus) input.focus();
  });
  // Keep the DOM value honest when the text is changed from outside (a tapped
  // suggestion, a history row): never overwrite while the user is mid-typing it.
  createEffect(on(() => props.value, (value) => {
    if (input && input.value !== value) input.value = value;
  }));

  return (
    <div
      ref={wrapRef}
      class="relative w-full"
      onFocusOut={(event) => {
        const next = event.relatedTarget as Node | null;
        if (!next || !wrapRef.contains(next)) {
          props.onFocusChange?.(false);
        }
      }}
    >
      <form
        role="search"
        class="sr-field vy-glass-pane flex h-12 w-full items-center gap-3 rounded-[14px] px-4 transition-colors duration-200 focus-within:border-white/35"
        onSubmit={(event) => {
          event.preventDefault();
          props.onFocusChange?.(false);
          props.onSubmit(input.value);
          input.blur();
        }}
      >
        <button type="submit" class="grid size-9 flex-none place-items-center rounded-full text-secondary transition-colors hover:text-primary active:scale-95" aria-label="Search">
          <SearchIcon size={18} />
        </button>
        <input
          id="global-search"
          ref={input}
          type="search"
          value={props.value}
          enterkeyhint="search"
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          placeholder="Search songs, artists, albums…"
          class="min-w-0 flex-1 bg-transparent type-body text-white placeholder:text-white/45 outline-none [&::-webkit-search-cancel-button]:hidden"
          onFocus={() => props.onFocusChange?.(true)}
          onInput={(event) => {
            props.onFocusChange?.(true);
            props.onInput(event.currentTarget.value);
          }}
          onKeyDown={(event) => props.onKeyDown?.(event)}
        />
        <Show when={props.value}>
          <button
            type="button"
            class="grid size-7 flex-none place-items-center rounded-full bg-white/[0.14] text-white/80 transition-[transform,opacity,background-color,color] duration-150 hover:bg-white/[0.24] hover:text-white active:scale-[0.94]"
            aria-label="Clear search"
            onClick={() => {
              props.onClear();
              input.focus();
            }}
          >
            <Icon of={X} size={14} />
          </button>
        </Show>
      </form>
      {props.dropdown}
    </div>
  );
}
