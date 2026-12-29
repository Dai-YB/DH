//! Native taskbar overlay. Draw locally without loading fonts or changing the window icon.
use tauri::image::Image;

// 3 × 5 glyphs keep the digits distinct when Explorer scales the overlay to 16px.
const GLYPHS: [[u8; 5]; 11] = [
    [7, 5, 5, 5, 7],
    [2, 6, 2, 2, 7],
    [7, 1, 7, 4, 7],
    [7, 1, 7, 1, 7],
    [5, 5, 7, 1, 1],
    [7, 4, 7, 1, 7],
    [7, 4, 7, 5, 7],
    [7, 1, 2, 2, 2],
    [7, 5, 7, 5, 7],
    [7, 5, 7, 1, 7],
    [0, 2, 7, 2, 0],
];

pub fn badge(count: u64) -> Option<Image<'static>> {
    if count == 0 {
        return None;
    }
    let digits = if count > 99 {
        "99+".to_owned()
    } else {
        count.to_string()
    };
    const SIDE: usize = 48;
    let mut pixels = vec![0; SIDE * SIDE * 4];
    let radius: usize = if digits.len() == 1 { 24 } else { 15 };
    for y in 0..SIDE {
        for x in 0..SIDE {
            let dx = radius.saturating_sub(x.min(SIDE - x - 1));
            let dy = radius.saturating_sub(y.min(SIDE - y - 1));
            if dx * dx + dy * dy <= radius * radius {
                pixels[(y * SIDE + x) * 4 + 3] = 255;
            }
        }
    }
    let scale = match digits.len() {
        1 => 6,
        2 => 5,
        _ => 4,
    };
    let left = (SIDE - (4 * digits.len() - 1) * scale) / 2;
    let top = (SIDE - 5 * scale) / 2;
    for (pos, digit) in digits.bytes().enumerate() {
        let index = if digit == b'+' {
            10
        } else {
            (digit - b'0') as usize
        };
        for (row, bits) in GLYPHS[index].iter().enumerate() {
            for col in 0..3 {
                if bits & (4 >> col) == 0 {
                    continue;
                }
                let x = left + (pos * 4 + col) * scale;
                let y = top + row * scale;
                for line in y..y + scale {
                    let start = (line * SIDE + x) * 4;
                    pixels[start..start + scale * 4].fill(255);
                }
            }
        }
    }
    Some(Image::new_owned(pixels, SIDE as u32, SIDE as u32))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlay_is_readable_and_clears_at_zero() {
        assert!(badge(0).is_none());
        for n in [1, 9, 10, 42, 99, 100, u64::MAX] {
            let icon = badge(n).unwrap();
            let rgba = icon.rgba();
            assert_eq!(rgba.len(), 48 * 48 * 4);
            assert_eq!(&rgba[..4], &[0; 4]);
            assert!(rgba.chunks_exact(4).any(|pixel| pixel == [0, 0, 0, 255]));
            assert!(rgba.chunks_exact(4).any(|pixel| pixel == [255; 4]));
        }
        assert_ne!(badge(1).unwrap().rgba(), badge(2).unwrap().rgba());
        assert_ne!(badge(9).unwrap().rgba(), badge(99).unwrap().rgba());
        assert_ne!(badge(99).unwrap().rgba(), badge(100).unwrap().rgba());
        assert_eq!(badge(100).unwrap().rgba(), badge(u64::MAX).unwrap().rgba());
    }
}
