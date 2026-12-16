import { sitePath } from './paths';
import type { SavedPlace } from './travels';

export const photo = (name: string) => sitePath(
  name.startsWith('/api/photos/') || name.startsWith('/api/mailbox/attachments/') ? name : `/photos/${name}.jpg`,
);
export const departure = Date.parse('2027-02-28T00:00:00-06:00');
export const texas = 'America/Chicago';
export const thailand = 'Asia/Bangkok';

type Photo = { image: string; alt: string };
export type Memory = Photo & {
  created?: string;
  album?: string;
  isAlbumCover?: boolean;
  albumCoverImage?: string;
  albumCoverPosition?: string;
  location?: string;
  place?: SavedPlace | null;
  kind?: 'photo' | 'video';
  thumb?: string;
  caption: string;
  sender: string;
  orientation?: 'portrait' | 'landscape';
  companion?: Photo;
};

export const still = (memory: Memory) => memory.thumb ?? (memory.kind === 'video' ? '' : memory.image);

export const memories: Memory[] = [
  { image: 'beach', location: 'Hua Hin, Thailand', caption: 'A little family adventure.', sender: 'Victoria', alt: 'Family walking hand in hand on the beach' },
  { image: 'bubbles', location: 'Hua Hin, Thailand', caption: 'Bubbles in the park.', sender: 'Victoria', alt: 'Z chasing bubbles outdoors' },
  { image: 'dinner', location: 'Hua Hin, Thailand', caption: 'Dinner from Bobby’s kitchen.', sender: 'Bobby', alt: 'Grilled dinner on an outdoor table' },
  { image: 'market', location: 'Bangkok, Thailand', caption: 'A day at the market.', sender: 'Victoria', alt: 'A visit to a colorful market' },
  { image: 'pool', location: 'Hua Hin, Thailand', caption: 'An afternoon by the pool.', sender: 'Bobby', alt: 'Family playing in the pool' },
  { image: 'villa', location: 'Hua Hin, Thailand', caption: 'A bit of sunshine at home.', sender: 'Victoria', alt: 'A sunny villa by the pool' },
  {
    image: 'bubbles-portrait',
    location: 'Hua Hin, Thailand',
    alt: 'Z reaching for bubbles at the park',
    orientation: 'portrait',
    companion: { image: 'pool-portrait', alt: 'Family playing together in the pool' },
    caption: 'Two moments from family playtime.',
    sender: 'Victoria',
  },
  {
    image: 'market-portrait',
    location: 'Bangkok, Thailand',
    alt: 'Portrait from a visit to a colorful market',
    orientation: 'portrait',
    caption: 'A stroll through the market.',
    sender: 'Victoria',
  },
];

export const travelDemoMemories: Memory[] = [
  ...memories,
  { image: 'dinner', location: 'Texas, United States', caption: 'Sample memory for Texas.', sender: 'Bobby', alt: 'Grilled dinner on an outdoor table' },
];
