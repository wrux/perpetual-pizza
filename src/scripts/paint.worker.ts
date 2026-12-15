import { bakedTexture, cheeseTexture, crustTexture } from './paint';

export type PaintJob = { what: 'cheese' | 'crust'; seed: number; image?: ImageData };

/** Paint what is asked for and hand the maps back without copying them. */
self.onmessage = ({ data }: MessageEvent<PaintJob>) => {
  const maps = data.image ? bakedTexture(data.image, data.what === 'crust') :
    data.what === 'cheese' ? cheeseTexture(data.seed) : crustTexture(data.seed);
  self.postMessage(maps, { transfer: [maps.color.buffer, maps.normal.buffer, maps.rough.buffer, maps.heightData.buffer] });
};
