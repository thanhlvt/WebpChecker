#version 300 es
precision highp float;

layout(location = 0) in vec2 a_pos;

uniform vec2 u_viewport_size;
uniform vec2 u_image_size;
uniform vec2 u_pan;
uniform float u_zoom;

out vec2 v_uv;

void main() {
  vec2 scaled_size = u_image_size * u_zoom;
  vec2 top_left = u_viewport_size * 0.5 + u_pan - scaled_size * 0.5;
  vec2 css_pos = top_left + a_pos * scaled_size;

  vec2 ndc = vec2(
    (css_pos.x / u_viewport_size.x) * 2.0 - 1.0,
    1.0 - (css_pos.y / u_viewport_size.y) * 2.0
  );

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = a_pos;
}
