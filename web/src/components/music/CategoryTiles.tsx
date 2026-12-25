import { ArrowRight } from 'lucide-solid';
import { For } from 'solid-js';
import { Icon } from '@/components/icons/Icon';
import { PrefetchLink } from '@/components/PrefetchLink';
import { hashStr } from '@/lib/format';
import type { GenreCategory } from '@/lib/types';

type CategoryGroup = { title: string; detail: string; items: GenreCategory[] };

const MOODS_SET = new Set([
  'chill', 'commute', 'energize', 'feel good', 'focus', 'gaming', 'party',
  'romance', 'sad', 'sleep', 'workout', 'celebration', 'relax', 'travel',
]);
const SOUTH_ASIAN = /^(afghani|assamese|bengali|bhojpuri|carnatic classical|desi hip-hop|devotional|diwali|ghazal\s*\/\s*sufi|gujarati|haryanvi|hindi|hindustani classical|indian indie|indian pop|kannada|malayalam|marathi|odia|punjabi|tamil|telugu|urdu)$/i;
const GLOBAL_ORDER = [
  'pop', 'hip-hop', 'r&b & soul', 'rock', 'dance & electronic', 'indie & alternative',
  'latin', 'country & americana', 'jazz', 'classical', 'metal', 'reggae & caribbean',
  'k-pop', 'j-pop', 'african', 'arabic', 'folk & acoustic', 'decades', 'family',
];
const SOUTH_ASIAN_ORDER = [
  'hindi', 'punjabi', 'tamil', 'telugu', 'bengali', 'marathi', 'malayalam', 'kannada',
  'gujarati', 'bhojpuri', 'haryanvi', 'indian pop', 'indian indie', 'desi hip-hop',
  'ghazal/sufi', 'hindustani classical', 'carnatic classical', 'devotional', 'diwali',
];

function ordered(items: GenreCategory[], preferred: string[]) {
  const rank = new Map(preferred.map((label, i) => [label.toLowerCase(), i]));
  return [...items].sort((a, b) => {
    const ar = rank.get(a.label.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
    const br = rank.get(b.label.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
    return ar - br || a.label.localeCompare(b.label);
  });
}

function categoryGroups(categories: GenreCategory[]): CategoryGroup[] {
  const moods: GenreCategory[] = [];
  const global: GenreCategory[] = [];
  const southAsian: GenreCategory[] = [];
  for (const category of categories) {
    const label = category.label.trim();
    if (MOODS_SET.has(label.toLowerCase())) moods.push(category);
    else if (SOUTH_ASIAN.test(label)) southAsian.push(category);
    else global.push(category);
  }
  return [
    { title: 'Moods & moments', detail: 'Find a sound for right now', items: moods },
    { title: 'Genres around the world', detail: 'From pop and jazz to Latin, K-pop and beyond', items: ordered(global, GLOBAL_ORDER) },
    { title: 'South Asian sounds', detail: 'Explore languages, traditions and new scenes', items: ordered(southAsian, SOUTH_ASIAN_ORDER) },
  ].filter((group) => group.items.length);
}

const ART_PALETTES = [
  ['#ff627c', '#4d1b58'], ['#ffb24b', '#793737'], ['#69d9c2', '#153f57'],
  ['#a994ff', '#342766'], ['#73baff', '#243c74'], ['#ff8e55', '#6a274d'],
  ['#f2d372', '#684153'], ['#5fe0a3', '#154e50'],
];

/** Fast, lightweight, GPU-composited sleeve with smooth gradients (no heavy repeating radials). */
function CategoryArtwork(props: { label: string }) {
  const seed = () => hashStr(props.label);
  const palette = () => ART_PALETTES[Math.abs(seed()) % ART_PALETTES.length]!;
  return (
    <span
      class="absolute inset-0"
      aria-hidden="true"
      style={{
        background: `linear-gradient(135deg, ${palette()[0]}cc 0%, ${palette()[1]} 65%, #0d0f18 100%)`,
      }}
    />
  );
}

function CategoryTile(props: { category: GenreCategory }) {
  const cat = () => props.category;
  return (
    <li>
      <PrefetchLink
        to={`/genre/${encodeURIComponent(cat().params)}/${encodeURIComponent(cat().label)}`}
        class="genre-tile group relative flex aspect-[1.75] items-end overflow-hidden rounded-[16px] border border-white/12 bg-white/[0.05] p-4 text-white shadow-[0_6px_20px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.25)] transition-[transform,border-color,background-color,box-shadow] duration-250 ease-out hover:-translate-y-1 hover:border-white/25 hover:bg-white/[0.09] hover:shadow-[0_14px_36px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.4)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-white"
      >
        <CategoryArtwork label={cat().label} />
        <span class="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent transition-opacity duration-200 group-hover:from-black/65" />
        <span class="relative z-[1] max-w-[85%] type-title-2-emphasized tracking-[-.02em] drop-shadow-[0_2px_8px_#0009]">{cat().label}</span>
        <span class="absolute right-3.5 bottom-3.5 z-[1] grid size-8 translate-y-1 place-items-center rounded-full border border-white/30 bg-black/55 shadow-[0_4px_12px_rgba(0,0,0,0.4)] text-white opacity-0 transition-[transform,opacity] duration-200 group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100" aria-hidden="true">
          <Icon of={ArrowRight} size={16} />
        </span>
      </PrefetchLink>
    </li>
  );
}

export function CategoryTiles(props: {
  categories: GenreCategory[];
  title?: string;
  compact?: boolean;
}) {
  const groups = () => categoryGroups(props.categories);
  const visibleGroups = () =>
    props.compact
      ? groups()
          .filter((group) => group.title !== 'South Asian sounds')
          .map((group) => ({ ...group, items: group.items.slice(0, 6) }))
      : groups();

  return (
    <div class="pt-4 pb-2" aria-label={props.title || 'Browse Categories'}>
      {props.title && <h2 class="mx-(--body-gutter) mt-2 mb-2 type-title-2-emphasized">{props.title}</h2>}
      <For each={visibleGroups()}>
        {(group) => (
          <div class="mt-6 first:mt-0">
            <div class="mx-(--body-gutter) mb-3 flex items-end justify-between gap-4">
              <div>
                <h3 class="type-title-3-emphasized">{group.title}</h3>
                <p class="mt-0.5 type-caption-1 text-secondary">{group.detail}</p>
              </div>
              {props.compact && (
                <PrefetchLink to="/browse" class="mb-0.5 inline-flex items-center gap-1 type-callout-emphasized text-secondary transition-colors hover:text-primary">
                  Explore all <Icon of={ArrowRight} size={14} />
                </PrefetchLink>
              )}
            </div>
            <ul class="mx-(--body-gutter) grid grid-cols-4 gap-4 max-lg:grid-cols-3 max-[607px]:grid-cols-2 max-[607px]:gap-2.5 [contain:paint]">
              <For each={group.items}>
                {(category) => <CategoryTile category={category} />}
              </For>
            </ul>
          </div>
        )}
      </For>
    </div>
  );
}
