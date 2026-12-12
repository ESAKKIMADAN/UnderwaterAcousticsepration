import type { ShaderMotionParams } from '../shader-mount.js';
import { type ShaderSizingParams, type ShaderSizingUniforms } from '../shader-sizing.js';
export declare const paperTextureMeta: {
    readonly maxCrumpleCount: 15;
};
/**
 * Static paper-like texture built from a combination of grain, noise and multiple fold patterns.
 * Works as an image filter or as a standalone texture.
 *
 * Fragment shader uniforms:
 * - u_image (sampler2D): Optional source image texture, premultiplied alpha
 * - u_isImage (bool): Whether a source image was provided
 * - u_imageAspectRatio (float): Aspect ratio of the source image
 * - u_colorBack (vec4): Color behind the paper sheet in RGBA
 * - u_colorPaper (vec4): Color of the paper sheet in RGBA
 * - u_colorShadow (vec4): Color of the patterns over the paper sheet in RGBA
 * - u_blending (float): Amount of image-to-paper blending (0 = original image color, 1 = image multiplied with the paper pattern), needs image (min 0, recommended 0 to 1)
 * - u_distortion (float): How much the image bends with the paper surface; negative values bend it the opposite way, needs image (no limits, recommended -1 to 1)
 * - u_clip (bool): Cuts the paper sheet to the image frame, needs image
 * - u_angle (float): Light direction in degrees, clockwise from the canvas top; also sets the direction of the roughness rows, needs crumples, wrinkles, folds, roughnessRows or drops > 0
 * - u_seed (float): Seed applied to every pattern: crumples, wrinkles, folds, roughness, fiber and drops (no limits, recommended 0 to 1000)
 * - u_roughness (float): Fine grain covering the surface evenly (min 0, recommended 0 to 1)
 * - u_roughnessSize (float): Scale of the roughness grain, needs roughness > 0 (no limits, recommended 0 to 1)
 * - u_roughnessRows (float): Aligns roughness into stripes: 0 = even scatter, 1 = laid-paper rows running across the angle direction, needs roughness > 0 (min 0, recommended 0 to 1)
 * - u_fiber (float): Curly thread-like noise covering the surface evenly (min 0, recommended 0 to 1)
 * - u_fiberSize (float): Scale of the fiber noise, needs fiber > 0 (no limits, recommended 0 to 1)
 * - u_folds (float): Straight vertical and horizontal fold lines producing ridges and valleys, depending on the angle value (0 to 1)
 * - u_foldSizeX (float): Size of the vertical folds; higher values give fewer and wider folds, needs folds > 0 (no limits, recommended 0 to 1)
 * - u_foldSizeY (float): Size of the horizontal folds; higher values give fewer and wider folds, needs folds > 0 (no limits, recommended 0 to 1)
 * - u_foldOffsetX (float): Shifts the vertical folds across the surface, needs folds > 0 (no limits, recommended 0 to 1)
 * - u_foldOffsetY (float): Shifts the horizontal folds across the surface, needs folds > 0 (no limits, recommended 0 to 1)
 * - u_wrinkles (float): Even facet pattern over the surface; looks like crumple lines but repeats instead of being counted; shaped by seed and angle (min 0, recommended 0 to 1)
 * - u_wrinkleSize (float): Scale of the wrinkle facets, needs wrinkles > 0 (no limits, recommended 0 to 1)
 * - u_crumples (float): Set of irregular folding lines, shaped by a combination of seed and angle values (min 0, recommended 0 to 1)
 * - u_crumpleCount (float): Number of facets in the crumple field, needs crumples > 0 (2 to 15, integer)
 * - u_drops (float): Speckle visibility; unlike other patterns it darkens the image instead of adding a colorShadow shape (min 0, recommended 0 to 1)
 * - u_noiseTexture (sampler2D): Pre-computed randomizer source texture
 *
 * Vertex shader outputs (used in fragment shader):
 * - v_imageUV (vec2): UV coordinates for sampling the source image, with fit, scale, rotation, and offset applied
 *
 * Vertex shader uniforms:
 * - u_resolution (vec2): Canvas resolution in pixels
 * - u_pixelRatio (float): Device pixel ratio
 * - u_originX (float): Reference point for positioning world width in the canvas (0 to 1)
 * - u_originY (float): Reference point for positioning world height in the canvas (0 to 1)
 * - u_fit (float): How to fit the rendered shader into the canvas dimensions (0 = none, 1 = contain, 2 = cover)
 * - u_scale (float): Overall zoom level of the graphics
 * - u_rotation (float): Overall rotation angle of the graphics in degrees
 * - u_offsetX (float): Horizontal offset of the graphics center (no limits, recommended -1 to 1)
 * - u_offsetY (float): Vertical offset of the graphics center (no limits, recommended -1 to 1)
 * - u_imageAspectRatio (float): Aspect ratio of the source image
 *
 */
export declare const paperTextureFragmentShader: string;
export interface PaperTextureUniforms extends ShaderSizingUniforms {
    u_image: HTMLImageElement | string | undefined;
    u_isImage: boolean;
    u_colorBack: [number, number, number, number];
    u_colorPaper: [number, number, number, number];
    u_colorShadow: [number, number, number, number];
    u_blending: number;
    u_distortion: number;
    u_clip: boolean;
    u_angle: number;
    u_seed: number;
    u_roughness: number;
    u_roughnessSize: number;
    u_roughnessRows: number;
    u_fiber: number;
    u_fiberSize: number;
    u_folds: number;
    u_foldSizeX: number;
    u_foldSizeY: number;
    u_foldOffsetX: number;
    u_foldOffsetY: number;
    u_wrinkles: number;
    u_wrinkleSize: number;
    u_crumples: number;
    u_crumpleCount: number;
    u_drops: number;
    u_noiseTexture?: HTMLImageElement;
}
export interface PaperTextureParams extends ShaderSizingParams, ShaderMotionParams {
    image?: HTMLImageElement | string;
    colorBack?: string;
    colorPaper?: string;
    colorShadow?: string;
    blending?: number;
    distortion?: number;
    clip?: boolean;
    angle?: number;
    seed?: number;
    roughness?: number;
    roughnessSize?: number;
    roughnessRows?: number;
    fiber?: number;
    fiberSize?: number;
    folds?: number;
    foldSizeX?: number;
    foldSizeY?: number;
    foldOffsetX?: number;
    foldOffsetY?: number;
    wrinkles?: number;
    wrinkleSize?: number;
    crumples?: number;
    crumpleCount?: number;
    drops?: number;
}
