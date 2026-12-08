// heic-decode ships without types: decode() gives the primary picture as RGBA pixels.
declare module "heic-decode" {
  interface Decoded {
    width: number;
    height: number;
    data: Uint8ClampedArray;
  }
  function decode(options: { buffer: Buffer | ArrayBuffer | Uint8Array }): Promise<Decoded>;
  export default decode;
}
