import quClosed from '@/assets/mascot/qu-closed.webp';
import quTalk from '@/assets/mascot/qu-talk.webp';
import quHappy from '@/assets/mascot/qu-happy.webp';
import quSide from '@/assets/mascot/qu-side.webp';
import quBlink from '@/assets/mascot/qu-blink.webp';
import quLiftedIdle from '@/assets/mascot/qu-lifted-idle.webp';
import quLiftedSide from '@/assets/mascot/qu-lifted-side.webp';
import quLiftedTalk from '@/assets/mascot/qu-lifted-talk.webp';
import quLiftedBlink from '@/assets/mascot/qu-lifted-blink.webp';
import type { MascotFrame } from './mascotLines';

export const MASCOT_ASSETS: Record<MascotFrame, string> = {
  closed: quClosed,
  talk: quTalk,
  happy: quHappy,
  side: quSide,
  blink: quBlink,
  'lifted-idle': quLiftedIdle,
  'lifted-side': quLiftedSide,
  'lifted-talk': quLiftedTalk,
  'lifted-blink': quLiftedBlink,
};
