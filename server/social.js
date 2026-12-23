const NETWORKS = [
  ['Instagram', 'instagram.com', 'P2003'],
  ['X', 'x.com', 'P2002'],
  ['TikTok', 'tiktok.com', 'P7085'],
  ['Facebook', 'facebook.com', 'P2013'],
  ['Threads', 'threads.net', 'P11892'],
  ['SoundCloud', 'soundcloud.com', 'P3040'],
];

function profileUrl(host, handle) {
  const name = String(handle || '').replace(/^@/, '').trim();
  if (
    !/^[\w.-]+$/.test(name) ||
    /^(\.+|share|sharer\.php|profile\.php|intent|home|explore|login|reels?|watch|store|shop|merch|events|groups|pages|i|p)$/i.test(name)
  ) {
    return null;
  }
  const prefix = ['threads.net', 'tiktok.com'].includes(host) ? '@' : '';
  return `https://${host}/${prefix}${name}`;
}

export function extractSocialMap(urls) {
  const links = {};
  for (const raw of urls || []) {
    try {
      let url = new URL(raw, 'https://www.youtube.com');
      if (/(^|\.)youtube\.com$/.test(url.hostname) && url.pathname === '/redirect') {
        const q = url.searchParams.get('q');
        if (!q) continue;
        url = new URL(q);
      }
      if (!/^https?:$/.test(url.protocol)) continue;
      const host = url.hostname.replace(/^(www|m|mobile)\./, '').toLowerCase();
      if (/support\.google\.com$/i.test(host)) continue;
      const canonical = host === 'twitter.com' ? 'x.com' : host === 'threads.com' ? 'threads.net' : host;
      const network = NETWORKS.find((n) => n[1] === canonical);
      const path = url.pathname.match(/^\/([^/]+)\/?$/)?.[1];
      if (!network || !path) continue;
      if (['tiktok.com', 'threads.net'].includes(canonical) && !path.startsWith('@')) continue;
      const clean = profileUrl(canonical, path);
      if (clean && !links[network[0]]) links[network[0]] = clean;
    } catch {}
  }
  return links;
}

export async function wikiSocial(name) {
  if (!name) return {};
  async function getJson(url) {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(3500),
      headers: { 'User-Agent': 'VyuneMusic/2.0 (artist metadata)' },
    });
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  }
  try {
    const params = new URLSearchParams({
      action: 'wbsearchentities',
      search: name,
      language: 'en',
      format: 'json',
      type: 'item',
      limit: '6',
    });
    const { search } = await getJson(`https://www.wikidata.org/w/api.php?${params}`);
    const matches = (search || []).filter((item) =>
      /\b(singer|songwriter|rapper|band|musician|composer|record producer|dj|vocalist|playback|hip[\s-]?hop|music(?:al)?\s*(?:duo|group|artist)|duo|lyricist|performer|recording artist)\b/i.test(
        item.description || '',
      ),
    );
    const id = (matches.find((item) => item.label?.toLowerCase() === name.toLowerCase()) || matches[0])?.id;
    if (!id || !/^Q\d+$/.test(id)) return {};
    // Fast wbgetentities claims endpoint (10x smaller & faster than Special:EntityData).
    const claimParams = new URLSearchParams({
      action: 'wbgetentities',
      ids: id,
      props: 'claims',
      format: 'json',
    });
    const data = await getJson(`https://www.wikidata.org/w/api.php?${claimParams}`);
    const claims = data?.entities?.[id]?.claims || {};
    const firstClaim = (prop) => {
      const values = (claims[prop] || []).filter((c) => c.rank !== 'deprecated' && !c.qualifiers?.P582);
      const raw = (values.find((c) => c.rank === 'preferred') || values[0])?.mainsnak?.datavalue?.value;
      return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
    };
    const links = {};
    for (const [label, host, property] of NETWORKS) {
      const raw = firstClaim(property);
      const clean = raw && profileUrl(host, raw);
      if (clean) links[label] = clean;
    }
    const spotifyId = firstClaim('P1902');
    if (spotifyId && /^[\w]+$/.test(spotifyId)) {
      links.Spotify = `https://open.spotify.com/artist/${spotifyId}`;
    }
    const appleId = firstClaim('P2850');
    if (appleId && /^\d+$/.test(appleId)) {
      links['Apple Music'] = `https://music.apple.com/artist/${appleId}`;
    }
    const website = firstClaim('P856');
    if (website && /^https?:\/\//i.test(website)) {
      links['Official Website'] = website.replace(/^http:\/\//i, 'https://');
    }
    return links;
  } catch {
    return {};
  }
}
