use std::{collections::BTreeMap, path::PathBuf};
use versemotion_core::{Canvas, DrawCommand as D, Fit, FramePlan};
use versemotion_draw::{MediaFrame, RenderedFrame, Renderer};

fn canvas(w: u32, h: u32) -> Canvas {
    Canvas {
        width: w,
        height: h,
        fps: 30,
    }
}
fn frame(n: u64, commands: Vec<D>) -> FramePlan {
    FramePlan { frame: n, commands }
}
fn px(f: &RenderedFrame, x: u32, y: u32) -> &[u8] {
    let i = ((y * f.width + x) * 4) as usize;
    &f.rgba[i..i + 4]
}
fn media(rgba: Vec<u8>) -> BTreeMap<String, MediaFrame> {
    BTreeMap::from([(
        "m".into(),
        MediaFrame {
            width: 2,
            height: 1,
            rgba,
        },
    )])
}
fn img(fit: Fit) -> D {
    D::Image {
        asset_id: "m".into(),
        fit,
    }
}
fn label(text: &str, family: &str, x: f32, y: f32, size: f32, opacity: f32) -> D {
    D::Lyrics {
        scene_id: "scene".into(),
        layer_id: "lyrics".into(),
        cue_id: "cue".into(),
        text: text.into(),
        x,
        y,
        font_family: family.into(),
        font_size: size,
        color: [240, 0, 0],
        opacity,
    }
}
fn ink(f: &RenderedFrame) -> (u32, u32, u32, u32) {
    let (mut x0, mut y0, mut x1, mut y1) = (f.width, f.height, 0, 0);
    for y in 0..f.height {
        for x in 0..f.width {
            if px(f, x, y)[0] > 8 {
                x0 = x0.min(x);
                x1 = x1.max(x);
                y0 = y0.min(y);
                y1 = y1.max(y);
            }
        }
    }
    assert!(x0 <= x1 && y0 <= y1, "caption produced no ink");
    (x0, y0, x1, y1)
}
#[test]
fn gap_is_opaque_black_and_encoded_channels_roundtrip() {
    let r = Renderer::new(&[]).unwrap();
    let f = r
        .render(
            &canvas(4, 2),
            &frame(0, vec![]),
            &BTreeMap::new(),
            &[0.; 128],
        )
        .unwrap();
    assert_eq!(f.rgb(), vec![0; 24]);
    assert!(f.rgba.chunks_exact(4).all(|p| p == [0, 0, 0, 255]));
    let f = r
        .render(
            &canvas(2, 1),
            &frame(0, vec![img(Fit::Cover)]),
            &media(vec![204, 64, 12, 255, 64, 128, 254, 255]),
            &[0.; 128],
        )
        .unwrap();
    assert_eq!(f.rgb(), [204, 64, 12, 64, 128, 254]);
    let png = f.png().unwrap();
    assert_eq!(&png[0..8], b"\x89PNG\r\n\x1a\n");
    use skia_safe::{
        image::CachingHint, images, AlphaType, ColorSpace, ColorType, Data, ImageInfo,
    };
    let decoded = images::deferred_from_encoded_data(Data::new_copy(&png), None).unwrap();
    let mut pixels = vec![0; 8];
    let info = ImageInfo::new(
        (2, 1),
        ColorType::RGBA8888,
        AlphaType::Opaque,
        ColorSpace::new_srgb(),
    );
    assert!(decoded.read_pixels(&info, &mut pixels, 8, (0, 0), CachingHint::Disallow));
    assert_eq!(pixels, f.rgba);
}
#[test]
fn centered_fit_preserves_aspect_and_alpha_over_prior_layer() {
    let r = Renderer::new(&[]).unwrap();
    let c = canvas(8, 8);
    let mut m = media(vec![255, 0, 0, 255, 0, 0, 255, 255]);
    m.insert(
        "overlay".into(),
        MediaFrame {
            width: 1,
            height: 1,
            rgba: vec![0, 255, 0, 128],
        },
    );
    let draw = |list| r.render(&c, &frame(0, list), &m, &[0.; 128]).unwrap();
    let contain = draw(vec![img(Fit::Contain)]);
    assert_eq!(px(&contain, 0, 0), [0, 0, 0, 255]);
    assert_eq!(px(&contain, 0, 2), [255, 0, 0, 255]);
    assert_eq!(px(&contain, 7, 5), [0, 0, 255, 255]);
    assert_eq!(px(&contain, 7, 6), [0, 0, 0, 255]);
    let cover = draw(vec![img(Fit::Cover)]);
    assert!(px(&cover, 0, 0)[0] > px(&cover, 0, 0)[2]);
    assert!(px(&cover, 7, 7)[2] > px(&cover, 7, 7)[0]);
    let video = D::Video {
        asset_id: "overlay".into(),
        fit: Fit::Cover,
    };
    let composite = draw(vec![img(Fit::Contain), video.clone()]);
    assert_eq!(px(&composite, 0, 2), [127, 128, 0, 255]);
    assert_eq!(
        px(&draw(vec![video, img(Fit::Contain)]), 0, 2),
        [255, 0, 0, 255]
    );
}
#[test]
fn pulse_grows_and_wave_responds_without_seek_history() {
    let r = Renderer::new(&[]).unwrap();
    let c = canvas(200, 100);
    let m = BTreeMap::new();
    let pulse = |scale| D::BassPulse {
        color: [240, 32, 0],
        opacity: 0.5,
        scale,
    };
    let wave = D::Waveform {
        color: [0, 240, 0],
        opacity: 1.,
        y: 75.,
    };
    let normal = frame(1, vec![pulse(1.), wave.clone()]);
    let expanded = frame(2, vec![pulse(2.), wave]);
    let a = r.render(&c, &normal, &m, &[0.; 128]).unwrap();
    let b = r.render(&c, &expanded, &m, &[1.; 128]).unwrap();
    let a2 = r.render(&c, &normal, &m, &[0.; 128]).unwrap();
    assert_eq!(a.rgba, a2.rgba);
    assert_eq!(a.png().unwrap(), a2.png().unwrap());
    assert!(px(&a, 99, 49)[0] > 100 && px(&a, 99, 49)[0] < 126);
    assert_eq!(px(&a, 148, 50)[0], 0);
    assert!(px(&b, 148, 50)[0] > 10);
    assert!(px(&a, 3, 75)[1] > 16);
    assert_eq!(px(&b, 3, 75)[1], 0);
    assert!(px(&b, 3, 63)[1] > 16);
}
#[test]
fn caption_anchor_moves_with_project_space_and_opacity() {
    let r = Renderer::new(&[]).unwrap();
    let c = canvas(220, 120);
    let m = BTreeMap::new();
    let draw = |x, y, size, opacity| {
        r.render(
            &c,
            &frame(3, vec![label("HOOH", "DejaVu Sans", x, y, size, opacity)]),
            &m,
            &[0.; 128],
        )
        .unwrap()
    };
    let raw = draw(80., 40., 20., 1.);
    let moved = draw(135., 70., 20., 1.);
    let a = ink(&raw);
    let b = ink(&moved);
    assert_eq!(
        (b.0 - a.0, b.1 - a.1, b.2 - a.2, b.3 - a.3),
        (55, 30, 55, 30)
    );
    assert!(((a.0 + a.2) as i32 - 160).abs() <= 5);
    assert!(((a.1 + a.3) as i32 - 80).abs() <= 8);
    let big = ink(&draw(100., 50., 30., 1.));
    assert!(big.2 - big.0 > a.2 - a.0);
    assert!(raw.rgba.chunks_exact(4).any(|p| p[0] >= 235));
    assert!(draw(80., 40., 20., 0.5)
        .rgba
        .chunks_exact(4)
        .all(|p| p[0] <= 121 && p[1] == 0 && p[2] == 0));
    assert!(draw(80., 40., 20., 0.).rgb().iter().all(|v| *v == 0));
}
#[test]
fn missing_font_warns_invalid_text_or_geometry_fails_without_partial_surface() {
    let r = Renderer::new(&[]).unwrap();
    let c = canvas(100, 70);
    let m = BTreeMap::new();
    let draw = |cmd| r.render(&c, &frame(0, vec![cmd]), &m, &[0.; 128]);
    let f = draw(label(
        "Hello",
        "No Such Studio Family 998",
        50.,
        35.,
        18.,
        1.,
    ))
    .unwrap();
    assert_eq!(f.warnings.len(), 1);
    assert!(f.warnings[0].contains("No Such Studio Family 998"));
    assert!(draw(label("שלום", "DejaVu Sans", 50., 35., 18., 1.))
        .unwrap_err()
        .to_string()
        .contains("shaping"));
    assert!(draw(label("ok", "bad\0family", 50., 35., 18., 1.)).is_err());
    assert!(draw(img(Fit::Cover)).is_err());
    let bad = media(vec![0; 7]);
    assert!(r
        .render(&c, &frame(0, vec![img(Fit::Cover)]), &bad, &[0.; 128])
        .is_err());
    assert!(r
        .render(
            &canvas(u32::MAX, u32::MAX),
            &frame(0, vec![]),
            &m,
            &[0.; 128]
        )
        .is_err());
    assert!(Renderer::new(&[PathBuf::from("does-not-exist-998.ttf")]).is_err());
}
#[test]
fn simple_cjk_uses_supplied_local_face_if_present() {
    let path = PathBuf::from("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc");
    if !path.is_file() {
        eprintln!("Noto CJK fixture not installed: opt-in local coverage skipped");
        return;
    }
    let r = Renderer::new(&[path]).unwrap();
    let f = r
        .render(
            &canvas(200, 80),
            &frame(
                0,
                vec![label("日本語", "Noto Sans CJK JP", 100., 40., 28., 1.)],
            ),
            &BTreeMap::new(),
            &[0.; 128],
        )
        .unwrap();
    let b = ink(&f);
    assert!(b.2 - b.0 > 55 && b.3 - b.1 > 18);
    assert!(f.warnings.is_empty());
    check_raster_bounds(&f);
}

#[test]
fn first_cut_preview_seeks_match_sequential_export_and_switch_at_45() {
    use versemotion_core::Project;
    let project = Project::from_json(include_str!(
        "../../../docs/examples/first-cut.versemotion.json"
    ))
    .unwrap();
    let c = project.canvas();
    let r = Renderer::new(&[]).unwrap();
    let media = BTreeMap::from([(
        "cover".into(),
        MediaFrame {
            width: 1,
            height: 1,
            rgba: vec![0, 0, 0, 255],
        },
    )]);
    // Keep the project layout and time unmodified. Captions have different masks;
    // black artwork and constant audio isolate exactly the caption transition.
    let render = |n| {
        let p = project.evaluate_frame(n, 0.).unwrap();
        r.render(&c, &p, &media, &[0.; 128]).unwrap()
    };
    assert!(render(0).text_bounds.is_empty());
    for (n, id) in [(3, "a"), (44, "a"), (45, "b"), (89, "b")] {
        let f = render(n);
        let [b] = f.text_bounds.as_slice() else {
            panic!("frame {n}: expected one visible cue")
        };
        assert_eq!(
            (&*b.scene_id, &*b.layer_id, &*b.cue_id),
            ("opening", "captions", id)
        );
        assert_eq!((b.anchor_x, b.anchor_y), (960., 540.));
    }
    let prev44 = render(44).rgba;
    let prev45 = render(45).rgba;
    assert_ne!(prev44, prev45);
    for n in 30..60 {
        let f = render(n);
        assert_eq!(
            f.rgba.as_slice(),
            if n < 45 { &prev44[..] } else { &prev45[..] },
            "frame {n}"
        );
    }
    let bright = |f: RenderedFrame| f.rgba.chunks_exact(4).map(|p| p[2]).max().unwrap();
    assert!(bright(render(3)) < bright(render(6)));
    assert_eq!(render(89).rgba, prev45);
}

// Independent oracle: inspect colored pixels, not font metrics or JS measurement.
fn check_raster_bounds(f: &RenderedFrame) {
    let b = &f.text_bounds[0];
    let (x0, y0, x1, y1) = ink(f);
    // Font metrics are continuous layout extents; Skia's hinted, anti-aliased
    // raster can differ by one edge pixel at a fractional origin.
    for (metric, raster) in [
        (b.x, x0),
        (b.y, y0),
        (b.x + b.width, x1 + 1),
        (b.y + b.height, y1 + 1),
    ] {
        assert!(
            (metric - raster as f32).abs() <= 1.5,
            "metric {metric}, raster {raster}, bounds {b:?}"
        );
    }
}

#[test]
fn glyph_bounds_follow_painted_ink_not_spaces_advance_or_typographic_line_box() {
    let r = Renderer::new(&[]).unwrap();
    for (w, h, size) in [(320, 180, 18.), (720, 1280, 48.), (1920, 1080, 93.)] {
        let c = canvas(w, h);
        let (x, y) = (w as f32 * 0.51 + 0.125, h as f32 * 0.44 + 0.625);
        let p = frame(
            9,
            vec![label("   first   \r\nJg", "DejaVu Sans", x, y, size, 1.)],
        );
        let f = r.render(&c, &p, &BTreeMap::new(), &[0.; 128]).unwrap();
        assert_eq!(f.text_bounds.len(), 1);
        let b = &f.text_bounds[0];
        assert_eq!(
            (&*b.scene_id, &*b.layer_id, &*b.cue_id),
            ("scene", "lyrics", "cue")
        );
        assert_eq!((b.anchor_x, b.anchor_y), (x, y));
        check_raster_bounds(&f);
        let repeat = r.render(&c, &p, &BTreeMap::new(), &[0.; 128]).unwrap();
        assert_eq!(repeat.text_bounds, f.text_bounds);
        assert_eq!(repeat.rgba, f.rgba);
    }
}

#[test]
fn no_selection_for_unpainted_text_and_clipped_selection_retains_original_anchor() {
    let r = Renderer::new(&[]).unwrap();
    let c = canvas(160, 90);
    let draw = |s, x, y, a| {
        r.render(
            &c,
            &frame(1, vec![label(s, "DejaVu Sans", x, y, 30., a)]),
            &BTreeMap::new(),
            &[0.; 128],
        )
        .unwrap()
    };
    for (s, x, a) in [
        ("Caption", 80., 0.),
        ("Caption", 80., 0.0001),
        ("", 80., 1.),
        ("  \r\n ", 80., 1.),
        ("Offscreen", -200., 1.),
    ] {
        let f = draw(s, x, 45., a);
        assert!(f.text_bounds.is_empty());
        assert!(f.rgba.chunks_exact(4).all(|p| p == [0, 0, 0, 255]));
    }
    let f = draw("HOOH", -2.5, 48., 1.);
    check_raster_bounds(&f);
    assert_eq!(f.text_bounds[0].x, 0.);
    assert_eq!(f.text_bounds[0].anchor_x, -2.5);
}

#[test]
fn back_to_front_overlap_uses_stable_ids_not_cue_content() {
    let r = Renderer::new(&[]).unwrap();
    let front = label("same", "DejaVu Sans", 80., 40., 18., 1.);
    let mut back = front.clone();
    if let D::Lyrics {
        layer_id, cue_id, ..
    } = &mut back
    {
        *layer_id = "back".into();
        *cue_id = "first".into();
    }
    let f = r
        .render(
            &canvas(160, 90),
            &frame(1, vec![back, front]),
            &BTreeMap::new(),
            &[0.; 128],
        )
        .unwrap();
    let ids: Vec<_> = f
        .text_bounds
        .iter()
        .map(|b| (&*b.layer_id, &*b.cue_id))
        .collect();
    assert_eq!(ids, [("back", "first"), ("lyrics", "cue")]);
}
