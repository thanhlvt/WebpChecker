use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct Vp8xFlags {
    pub icc: bool,
    pub alpha: bool,
    pub exif: bool,
    pub xmp: bool,
    pub animation: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BlendMode {
    AlphaBlend,
    NoBlend,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DisposeMode {
    None,
    Background,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CompressionKind {
    Lossy,
    Lossless,
    LossyWithAlpha,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AnmfChunkMeta {
    pub index: usize,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub duration_ms: u32,
    pub blend: BlendMode,
    pub dispose: DisposeMode,
    pub compression: CompressionKind,
    pub has_alpha_chunk: bool,
    pub payload_bytes: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChunkSummary {
    pub fourcc: String,
    pub offset: usize,
    pub size: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RiffMetadata {
    pub file_size: u64,
    pub riff_size: u32,
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub is_animated: bool,
    pub has_vp8x: bool,
    pub vp8x_flags: Vp8xFlags,
    pub bg_color: Option<u32>,
    pub loop_count: u16,
    pub has_iccp: bool,
    pub has_exif: bool,
    pub has_xmp: bool,
    pub chunks: Vec<ChunkSummary>,
    pub anmf_frames: Vec<AnmfChunkMeta>,
}

fn read_u16_le(bytes: &[u8]) -> Option<u16> {
    bytes.get(0..2).map(|b| u16::from_le_bytes([b[0], b[1]]))
}

fn read_u24_le(bytes: &[u8]) -> Option<u32> {
    bytes
        .get(0..3)
        .map(|b| (b[0] as u32) | ((b[1] as u32) << 8) | ((b[2] as u32) << 16))
}

fn read_u32_le(bytes: &[u8]) -> Option<u32> {
    bytes
        .get(0..4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn parse_vp8_dimensions(payload: &[u8]) -> Option<(u32, u32)> {
    // Keyframe starts with 3-byte frame tag (bit 0 == 0 for keyframe), then 0x9d 0x01 0x2a.
    if payload.len() < 10 {
        return None;
    }
    if payload[0] & 0x01 != 0 {
        return None;
    }
    if payload[3] != 0x9d || payload[4] != 0x01 || payload[5] != 0x2a {
        return None;
    }
    let w = read_u16_le(&payload[6..8])? & 0x3fff;
    let h = read_u16_le(&payload[8..10])? & 0x3fff;
    Some((w as u32, h as u32))
}

fn parse_vp8l_dimensions(payload: &[u8]) -> Option<(u32, u32, bool)> {
    if payload.len() < 5 || payload[0] != 0x2f {
        return None;
    }
    let bits = read_u32_le(&payload[1..5])?;
    let width = (bits & 0x3fff) + 1;
    let height = ((bits >> 14) & 0x3fff) + 1;
    let has_alpha = ((bits >> 28) & 1) != 0;
    Some((width, height, has_alpha))
}

fn parse_anmf_subchunks(sub_bytes: &[u8]) -> (CompressionKind, bool) {
    let mut offset = 0usize;
    let mut has_alpha = false;
    let mut has_vp8 = false;
    let mut has_vp8l = false;

    while offset + 8 <= sub_bytes.len() {
        let fourcc = &sub_bytes[offset..offset + 4];
        let size = read_u32_le(&sub_bytes[offset + 4..offset + 8]).unwrap_or(0) as usize;
        let payload_start = offset + 8;
        let payload_end = payload_start.saturating_add(size).min(sub_bytes.len());

        match fourcc {
            b"ALPH" => has_alpha = true,
            b"VP8 " => has_vp8 = true,
            b"VP8L" => has_vp8l = true,
            _ => {}
        }

        let padded_size = size + (size & 1);
        offset = payload_start.saturating_add(padded_size);
        if payload_end == sub_bytes.len() {
            break;
        }
    }

    let compression = if has_vp8l {
        CompressionKind::Lossless
    } else if has_vp8 && has_alpha {
        CompressionKind::LossyWithAlpha
    } else if has_vp8 {
        CompressionKind::Lossy
    } else {
        CompressionKind::Unknown
    };

    (compression, has_alpha)
}

pub fn parse_riff(bytes: &[u8]) -> Result<RiffMetadata, String> {
    if bytes.len() < 12 {
        return Err("File is too small to be a valid RIFF/WebP file".to_string());
    }
    if &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return Err("Invalid WebP header: missing RIFF/WEBP signature".to_string());
    }

    let riff_size = read_u32_le(&bytes[4..8]).unwrap_or(0);
    let mut has_vp8x = false;
    let mut vp8x_flags = Vp8xFlags::default();
    let mut canvas_width = 0u32;
    let mut canvas_height = 0u32;
    let mut bg_color = None;
    let mut loop_count = 0u16;
    let mut has_iccp = false;
    let mut has_exif = false;
    let mut has_xmp = false;
    let mut chunks = Vec::new();
    let mut anmf_frames = Vec::new();
    let mut first_image_dims: Option<(u32, u32)> = None;
    let mut first_image_alpha = false;

    let mut offset = 12usize;
    while offset + 8 <= bytes.len() {
        let fourcc_bytes = &bytes[offset..offset + 4];
        let fourcc = String::from_utf8_lossy(fourcc_bytes).to_string();
        let chunk_size = read_u32_le(&bytes[offset + 4..offset + 8])
            .ok_or_else(|| "Truncated RIFF chunk size".to_string())?;
        let payload_start = offset + 8;
        let payload_end = payload_start.saturating_add(chunk_size as usize);
        if payload_end > bytes.len() {
            return Err(format!("Truncated chunk '{fourcc}' at offset {offset}"));
        }
        let payload = &bytes[payload_start..payload_end];

        chunks.push(ChunkSummary {
            fourcc: fourcc.clone(),
            offset,
            size: chunk_size,
        });

        match fourcc_bytes {
            b"VP8X" => {
                if payload.len() < 10 {
                    return Err("Invalid VP8X chunk: expected at least 10 bytes".to_string());
                }
                has_vp8x = true;
                let flags = payload[0];
                vp8x_flags = Vp8xFlags {
                    icc: (flags & 0x20) != 0,
                    alpha: (flags & 0x10) != 0,
                    exif: (flags & 0x08) != 0,
                    xmp: (flags & 0x04) != 0,
                    animation: (flags & 0x02) != 0,
                };
                canvas_width = read_u24_le(&payload[4..7]).unwrap_or(0) + 1;
                canvas_height = read_u24_le(&payload[7..10]).unwrap_or(0) + 1;
                has_iccp |= vp8x_flags.icc;
                has_exif |= vp8x_flags.exif;
                has_xmp |= vp8x_flags.xmp;
            }
            b"ANIM" => {
                if payload.len() < 6 {
                    return Err("Invalid ANIM chunk: expected at least 6 bytes".to_string());
                }
                bg_color = read_u32_le(&payload[0..4]);
                loop_count = read_u16_le(&payload[4..6]).unwrap_or(0);
            }
            b"ANMF" => {
                if payload.len() < 16 {
                    return Err("Invalid ANMF chunk: expected at least 16 bytes".to_string());
                }
                let x = read_u24_le(&payload[0..3]).unwrap_or(0) * 2;
                let y = read_u24_le(&payload[3..6]).unwrap_or(0) * 2;
                let width = read_u24_le(&payload[6..9]).unwrap_or(0) + 1;
                let height = read_u24_le(&payload[9..12]).unwrap_or(0) + 1;
                let duration_ms = read_u24_le(&payload[12..15]).unwrap_or(0);
                let flags = payload[15];
                let dispose = if (flags & 0x01) != 0 {
                    DisposeMode::Background
                } else {
                    DisposeMode::None
                };
                let blend = if (flags & 0x02) != 0 {
                    BlendMode::NoBlend
                } else {
                    BlendMode::AlphaBlend
                };
                let (compression, has_alpha_chunk) = parse_anmf_subchunks(&payload[16..]);
                anmf_frames.push(AnmfChunkMeta {
                    index: anmf_frames.len(),
                    x,
                    y,
                    width,
                    height,
                    duration_ms,
                    blend,
                    dispose,
                    compression,
                    has_alpha_chunk,
                    payload_bytes: chunk_size.saturating_sub(16),
                });
            }
            b"ALPH" => {
                first_image_alpha = true;
            }
            b"VP8 " => {
                if first_image_dims.is_none() {
                    first_image_dims = parse_vp8_dimensions(payload);
                }
            }
            b"VP8L" => {
                if first_image_dims.is_none() {
                    if let Some((w, h, alpha)) = parse_vp8l_dimensions(payload) {
                        first_image_dims = Some((w, h));
                        first_image_alpha |= alpha;
                    }
                }
            }
            b"ICCP" => has_iccp = true,
            b"EXIF" => has_exif = true,
            b"XMP " => has_xmp = true,
            _ => {}
        }

        let padded = (chunk_size as usize) + ((chunk_size as usize) & 1);
        offset = payload_start.saturating_add(padded);
    }

    if (canvas_width == 0 || canvas_height == 0) && first_image_dims.is_some() {
        let (w, h) = first_image_dims.unwrap();
        canvas_width = w;
        canvas_height = h;
    }

    if !has_vp8x && first_image_alpha {
        vp8x_flags.alpha = true;
    }

    let is_animated = vp8x_flags.animation || !anmf_frames.is_empty();

    Ok(RiffMetadata {
        file_size: bytes.len() as u64,
        riff_size,
        canvas_width,
        canvas_height,
        is_animated,
        has_vp8x,
        vp8x_flags,
        bg_color,
        loop_count,
        has_iccp,
        has_exif,
        has_xmp,
        chunks,
        anmf_frames,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_chunk(dst: &mut Vec<u8>, fourcc: &[u8; 4], payload: &[u8]) {
        dst.extend_from_slice(fourcc);
        dst.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        dst.extend_from_slice(payload);
        if payload.len() % 2 == 1 {
            dst.push(0);
        }
    }

    fn build_synthetic_riff() -> Vec<u8> {
        let mut body = Vec::new();
        body.extend_from_slice(b"WEBP");

        // VP8X: animation + alpha + icc (0x02 | 0x10 | 0x20 = 0x32), 64x32
        let mut vp8x = [0u8; 10];
        vp8x[0] = 0x32;
        vp8x[4..7].copy_from_slice(&(63u32).to_le_bytes()[0..3]);
        vp8x[7..10].copy_from_slice(&(31u32).to_le_bytes()[0..3]);
        push_chunk(&mut body, b"VP8X", &vp8x);

        // ANIM: bg_color = 0x11223344, loop_count = 3
        let mut anim = [0u8; 6];
        anim[0..4].copy_from_slice(&0x11223344u32.to_le_bytes());
        anim[4..6].copy_from_slice(&3u16.to_le_bytes());
        push_chunk(&mut body, b"ANIM", &anim);

        // ANMF 0: x=4 (2*2), y=6 (3*2), w=16 (15+1), h=8 (7+1), dur=120ms, dispose=Background(1), blend=NoBlend(2) => flags=3
        let mut anmf = Vec::new();
        anmf.extend_from_slice(&2u32.to_le_bytes()[0..3]);
        anmf.extend_from_slice(&3u32.to_le_bytes()[0..3]);
        anmf.extend_from_slice(&15u32.to_le_bytes()[0..3]);
        anmf.extend_from_slice(&7u32.to_le_bytes()[0..3]);
        anmf.extend_from_slice(&120u32.to_le_bytes()[0..3]);
        anmf.push(0x03);
        push_chunk(&mut anmf, b"ALPH", &[0, 1, 2]);
        push_chunk(&mut anmf, b"VP8 ", &[0, 0, 0, 0x9d, 0x01, 0x2a, 16, 0, 8, 0]);
        push_chunk(&mut body, b"ANMF", &anmf);

        let mut riff = Vec::new();
        riff.extend_from_slice(b"RIFF");
        riff.extend_from_slice(&(body.len() as u32).to_le_bytes());
        riff.extend_from_slice(&body);
        riff
    }

    #[test]
    fn parses_synthetic_animated_riff() {
        let data = build_synthetic_riff();
        let meta = parse_riff(&data).expect("should parse synthetic RIFF");

        assert_eq!(meta.canvas_width, 64);
        assert_eq!(meta.canvas_height, 32);
        assert!(meta.is_animated);
        assert!(meta.has_vp8x);
        assert!(meta.vp8x_flags.animation);
        assert!(meta.vp8x_flags.alpha);
        assert!(meta.vp8x_flags.icc);
        assert!(!meta.vp8x_flags.exif);
        assert_eq!(meta.bg_color, Some(0x11223344));
        assert_eq!(meta.loop_count, 3);
        assert_eq!(meta.anmf_frames.len(), 1);

        let f = &meta.anmf_frames[0];
        assert_eq!(f.x, 4);
        assert_eq!(f.y, 6);
        assert_eq!(f.width, 16);
        assert_eq!(f.height, 8);
        assert_eq!(f.duration_ms, 120);
        assert_eq!(f.dispose, DisposeMode::Background);
        assert_eq!(f.blend, BlendMode::NoBlend);
        assert_eq!(f.compression, CompressionKind::LossyWithAlpha);
        assert!(f.has_alpha_chunk);
    }

    #[test]
    fn rejects_invalid_header() {
        assert!(parse_riff(b"NOT_A_WEBP_FILE").is_err());
        assert!(parse_riff(b"RIFF\x04\x00\x00\x00AVI ").is_err());
    }
}
