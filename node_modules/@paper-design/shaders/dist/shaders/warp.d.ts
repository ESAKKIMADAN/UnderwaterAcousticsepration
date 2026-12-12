import type { vec4 } from '../types.js';
import type { ShaderMotionParams } from '../shader-mount.js';
import { type ShaderSizingParams, type ShaderSizingUniforms } from '../shader-sizing.js';
export declare const warpMeta: {
    readonly maxColorCount: 10;
};
/**
 * Animated color fields warped by noise and swirls, applied over base patterns
 * (checks, stripes, or split edge). Blends up to 10 colors with adjustable distribution,
 * softness, distortion, and swirl. Great for fluid, smoky, or marbled effects.
 *
 * Fragment shader uniforms:
 * - u_time (float): Animation time
 * - u_colors (vec4[]): Up to 10 gradient colors in RGBA
 * - u_colorsCount (float): Number of active colors
 * - u_proportion (float): Blend point between two colors, 0.5 = equal distribution (no limits, recommended 0 to 1)
 * - u_softness (float): Color transition sharpness, 0 = hard edge, 1 = smooth gradient (min 0, recommended 0 to 1)
 * - u_shape (float): Base pattern type (0 = checks, 1 = stripes, 2 = edge)
 * - u_shapeScale (float): Zoom level of the base pattern (min 0, recommended 0 to 2)
 * - u_distortion (float): Strength of noise-based distortion (min 0, recommended 0 to 2)
 * - u_swirl (float): Strength of the swirl distortion, needs swirlIterations > 1 (min 0, recommended 0 to 2)
 * - u_swirlIterations (float): Number of layered swirl passes (integer), needs swirl > 0 (1 to 20, integer)
 * - u_noiseTexture (sampler2D): Pre-computed randomizer source texture
 *
 * Vertex shader outputs (used in fragment shader):
 * - v_patternUV (vec2): UV coordinates for pattern with global sizing (rotation, scale, offset, etc) applied
 *
 * Vertex shader uniforms:
 * - u_resolution (vec2): Canvas resolution in pixels
 * - u_pixelRatio (float): Device pixel ratio
 * - u_originX (float): Reference point for positioning world width in the canvas (0 to 1)
 * - u_originY (float): Reference point for positioning world height in the canvas (0 to 1)
 * - u_worldWidth (float): Virtual graphic width before scaling to fit the canvas
 * - u_worldHeight (float): Virtual graphic height before scaling to fit the canvas
 * - u_fit (float): How to fit the rendered shader into the canvas dimensions (0 = none, 1 = contain, 2 = cover)
 * - u_scale (float): Overall zoom level of the graphics
 * - u_rotation (float): Overall rotation angle of the graphics in degrees
 * - u_offsetX (float): Horizontal offset of the graphics center (no limits, recommended -1 to 1)
 * - u_offsetY (float): Vertical offset of the graphics center (no limits, recommended -1 to 1)
 *
 */
export declare const warpFragmentShader: string;
export interface WarpUniforms extends ShaderSizingUniforms {
    u_colors: vec4[];
    u_colorsCount: number;
    u_proportion: number;
    u_softness: number;
    u_shape: (typeof WarpPatterns)[WarpPattern];
    u_shapeScale: number;
    u_distortion: number;
    u_swirl: number;
    u_swirlIterations: number;
    u_noiseTexture?: HTMLImageElement;
}
export interface WarpParams extends ShaderSizingParams, ShaderMotionParams {
    colors?: string[];
    proportion?: number;
    softness?: number;
    shape?: WarpPattern;
    shapeScale?: number;
    distortion?: number;
    swirl?: number;
    swirlIterations?: number;
}
export declare const WarpPatterns: {
    readonly checks: 0;
    readonly stripes: 1;
    readonly edge: 2;
};
export type WarpPattern = keyof typeof WarpPatterns;
