fn u24(bytes: &[u8]) -> usize {
    usize::from(bytes[0]) | usize::from(bytes[1]) << 8 | usize::from(bytes[2]) << 16
}

// Validates the static WebP container and coded dimensions without allocating pixels.
pub fn dimensions(bytes: &[u8]) -> Option<(usize, usize)> {
    if bytes.len() < 20 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WEBP" ||
        u32::from_le_bytes(bytes[4..8].try_into().ok()?) as usize != bytes.len() - 8 { return None; }
    let mut canvas = None;
    let mut frame = None;
    let mut pos = 12;
    while pos < bytes.len() {
        let header = bytes.get(pos..pos.checked_add(8)?)?;
        let size = u32::from_le_bytes(header[4..8].try_into().ok()?) as usize;
        let start = pos + 8;
        let end = start.checked_add(size)?;
        let next = end.checked_add(size & 1)?;
        let data = bytes.get(start..end)?;
        if next > bytes.len() { return None; }
        match &header[..4] {
            b"ANIM" | b"ANMF" => return None,
            b"VP8X" => {
                if pos != 12 || size != 10 || data[0] & 2 != 0 { return None; }
                canvas = Some((u24(&data[4..7]) + 1, u24(&data[7..10]) + 1));
            }
            b"VP8 " => {
                if frame.is_some() || size <= 10 || data[0] & 1 != 0 || data[3..6] != [0x9d, 0x01, 0x2a] { return None; }
                frame = Some(((u16::from_le_bytes(data[6..8].try_into().ok()?) & 0x3fff) as usize,
                    (u16::from_le_bytes(data[8..10].try_into().ok()?) & 0x3fff) as usize));
            }
            b"VP8L" => {
                if frame.is_some() || size <= 5 || data[0] != 0x2f { return None; }
                let bits = u32::from_le_bytes(data[1..5].try_into().ok()?);
                if bits >> 29 != 0 { return None; }
                frame = Some(((bits & 0x3fff) as usize + 1, ((bits >> 14) & 0x3fff) as usize + 1));
            }
            _ => {}
        }
        pos = next;
    }
    let (w, h) = frame?;
    if w == 0 || h == 0 || w > 8192 || h > 8192 || w.checked_mul(h)? > 4096 * 4096 ||
        canvas.is_some_and(|size| size != (w,h)) { return None; }
    Some((w,h))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_static_containers_on_real_role_assets() {
        let bytes = include_bytes!("../../assets/roles/jingjing/spritesheet.webp");
        assert_eq!(dimensions(bytes).unwrap().0, 1536);
        assert!(dimensions(&bytes[..bytes.len()-1]).is_none());
        let mut invalid = bytes.to_vec();
        invalid[12..16].copy_from_slice(b"ANMF");
        assert!(dimensions(&invalid).is_none());
    }
}
