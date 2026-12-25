import { MASCOT_ASSETS } from './mascotAssets';
import { MascotSpriteCore, type MascotSpriteProps } from './MascotSpriteCore';

export function MascotSprite(props: MascotSpriteProps) {
  return <MascotSpriteCore {...props} assets={MASCOT_ASSETS} />;
}
