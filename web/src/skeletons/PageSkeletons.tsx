import { PageHeader } from '@/components/PageHeader';

// Lightweight spinner fallbacks (zero blocky dead skeleton boxes).
function MinimalSpinner(props: { title?: string }) {
  return (
    <div aria-busy="true">
      {props.title && <PageHeader title={props.title} />}
      <div class="grid min-h-[55vh] place-items-center">
        <div class="size-7 animate-spin rounded-full border-2 border-white/15 border-t-white/80" />
      </div>
    </div>
  );
}

export function HomeSkeleton() {
  return <MinimalSpinner />;
}

export function NewSkeleton() {
  return <MinimalSpinner title="New" />;
}

export function SearchSkeleton() {
  return <MinimalSpinner />;
}

export function AlbumSkeleton() {
  return <MinimalSpinner />;
}

export function PlaylistSkeleton() {
  return <MinimalSpinner />;
}

export function ArtistSkeleton() {
  return <MinimalSpinner />;
}

export function PlainSkeleton() {
  return <MinimalSpinner />;
}
