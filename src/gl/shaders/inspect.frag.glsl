#version 300 es
precision highp float;

in vec2 v_uv;

uniform sampler2D u_texture;
uniform int u_view_mode;
uniform float u_checker_size;

out vec4 out_color;

void main() {
  vec4 tex = texture(u_texture, v_uv);

  if (u_view_mode == 1) {
    // RGB Only: expose raw RGB even where alpha == 0
    out_color = vec4(tex.rgb, 1.0);
  } else if (u_view_mode == 2) {
    // Alpha Grayscale
    out_color = vec4(vec3(tex.a), 1.0);
  } else if (u_view_mode == 3) {
    // Alpha Heatmap: highlight semi-transparent pixels (0 < a < 1)
    if (tex.a <= 0.002) {
      out_color = vec4(0.06, 0.07, 0.10, 1.0);
    } else if (tex.a >= 0.998) {
      out_color = vec4(0.86, 0.95, 1.0, 1.0);
    } else {
      vec3 fringe = mix(vec3(1.0, 0.15, 0.35), vec3(1.0, 0.85, 0.1), tex.a);
      out_color = vec4(fringe, 1.0);
    }
  } else {
    // 0: RGBA composited over screen-space checkerboard
    vec2 cell = floor(gl_FragCoord.xy / max(u_checker_size, 1.0));
    float checker = mod(cell.x + cell.y, 2.0);
    vec3 bg = mix(vec3(0.18, 0.19, 0.21), vec3(0.27, 0.28, 0.31), checker);
    out_color = vec4(mix(bg, tex.rgb, tex.a), 1.0);
  }
}
