/* SearchBar.tsx — SearchField: one pill with the magnifier as the
 * submit button on the left, the text in the middle, and a clear (×) on the
 * right that appears once there is something to clear. Return submits too. */

import { createEffect, on, onMount, Show } from 'solid-js';
import { X } from 'lucide-solid';
import { SearchIcon } from '@/components/icons/NavIcons';

export function SearchBar(props: {
  value: string;
  onInput: (text: string) => void;
  onSubmit: (text: string) => void;
  onClear: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  autofocus?: boolean;
}) {
  let input!: HTMLInputElement;
  onMount(() => {
    if (props.autofocus) input.focus();
  });
  // Keep the DOM value honest when the text is changed from outside (a tapped
  // suggestion, a history row): never overwrite while the user is mid-typing it.
  createEffect(on(() => props.value, (value) => {
    if (input && input.value !== value) input.value = value;
  }));

  return (
    <form
      role="search"
      class="sr-field flex h-12 w-full max-w-[640px] items-center gap-3 rounded-full border border-white/[0.14] bg-white/[0.07] px-4 backdrop-blur-xl transition-all duration-200 focus-within:border-white/25 focus-within:bg-white/[0.10]"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit(input.value);
        input.blur();
      }}
    >
      <button type="submit" class="grid size-9 flex-none place-items-center rounded-full text-secondary transition-colors hover:text-primary active:scale-95" aria-label="Search">
        <SearchIcon size={18} />
      </button>
      <input
        ref={input}
        type="search"
        value={props.value}
        enterkeyhint="search"
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        placeholder="Search songs, artists, albums…"
        class="min-w-0 flex-1 bg-transparent type-body text-white placeholder:text-white/40 outline-none [&::-webkit-search-cancel-button]:hidden"
        onInput={(event) => props.onInput(event.currentTarget.value)}
        onKeyDown={(event) => props.onKeyDown?.(event)}
      />
      <Show when={props.value}>
        <button
          type="button"
          class="grid size-7 flex-none place-items-center rounded-full bg-white/[0.09] text-white/75 backdrop-blur-md transition-all duration-150 hover:bg-white/[0.18] hover:text-white active:scale-90"
          aria-label="Clear search"
          onClick={() => {
            props.onClear();
            input.focus();
          }}
        >
          <X size={14} strokeWidth={2} />
        </button>
      </Show>
    </form>
  );
}
