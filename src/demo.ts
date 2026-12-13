import { sitePath } from './paths';

export const photo = (name: string) => sitePath(name.startsWith('/api/photos/') ? name : `/photos/${name}.jpg`);
export const departure = Date.parse('2027-02-28T00:00:00-06:00');
export const texas = 'America/Chicago';
export const thailand = 'Asia/Bangkok';

type Photo = { image: string; alt: string };
export type Memory = Photo & {
  created?: string;
  caption: string;
  sender: string;
  orientation?: 'portrait' | 'landscape';
  companion?: Photo;
};

export const memories: Memory[] = [
  { image: 'beach', caption: 'A little family adventure.', sender: 'Victoria', alt: 'Family walking hand in hand on the beach' },
  { image: 'bubbles', caption: 'Bubbles in the park.', sender: 'Victoria', alt: 'Z chasing bubbles outdoors' },
  { image: 'dinner', caption: 'Dinner from Bobby’s kitchen.', sender: 'Bobby', alt: 'Grilled dinner on an outdoor table' },
  { image: 'market', caption: 'A day at the market.', sender: 'Victoria', alt: 'A visit to a colorful market' },
  { image: 'pool', caption: 'An afternoon by the pool.', sender: 'Bobby', alt: 'Family playing in the pool' },
  { image: 'villa', caption: 'A bit of sunshine at home.', sender: 'Victoria', alt: 'A sunny villa by the pool' },
  {
    image: 'bubbles-portrait',
    alt: 'Z reaching for bubbles at the park',
    orientation: 'portrait',
    companion: { image: 'pool-portrait', alt: 'Family playing together in the pool' },
    caption: 'Two moments from family playtime.',
    sender: 'Victoria',
  },
  {
    image: 'market-portrait',
    alt: 'Portrait from a visit to a colorful market',
    orientation: 'portrait',
    caption: 'A stroll through the market.',
    sender: 'Victoria',
  },
];
