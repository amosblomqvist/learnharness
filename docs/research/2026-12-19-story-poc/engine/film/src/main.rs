//! story-film <frames.tsv> <fonts folder> <out.mp4> <gpu|cpu>
//! Draws and encodes the frames that engine/frames.js wrote: one line each, its number, a tab, its SVG.
//! The film has only those frames, one after another. engine/export.mjs gives each its real moment.
use fframes::{cpu::CpuRenderingBackend, *};
use fframes_skia_renderer::{vulkan::SkiaVulkanCtx, *};

const SIZE: (usize, usize) = (1080, 1920);

struct Story(Vec<String>);

impl Video for Story {
    const FPS: usize = 30;
    const WIDTH: usize = SIZE.0;
    const HEIGHT: usize = SIZE.1;
    const BACKGROUND_COLOR: Color = Color { r: 0x14, g: 0x14, b: 0x14, a: 255 };

    fn duration(&self) -> Duration<'_> {
        Duration::Frames(self.0.len())
    }

    fn audio(&self) -> AudioMap<'_> {
        AudioMap::none()
    }

    fn render_frame<'a>(&'a self, frame: Frame, _: &FFramesContext<'a, '_>) -> Svgr<'a> {
        Svgr::from(self.0[frame.index].clone())
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let [_, frames, fonts, out, how] = &std::env::args().collect::<Vec<_>>()[..] else {
        return Err("story-film <frames.tsv> <fonts folder> <out.mp4> <gpu|cpu>".into());
    };
    let story = Story(std::fs::read_to_string(frames)?.lines().filter_map(|l| Some(l.split_once('\t')?.1.to_owned())).collect());
    let folder = MediaDirectory::read_folder(fonts)?;
    let media = folder.process_media_source()?;
    let gpu = how == "gpu";
    // No frames that look ahead ("bf"): export.mjs puts the pictures at their moments in the order they come.
    let video_encoder_options = EncoderOptions {
        preferred_encoder: Some(if gpu { "h264_vulkan" } else { "libx264" }),
        codec_params: Some(if gpu { &[("qp", "20"), ("bf", "0")] } else { &[("crf", "20"), ("preset", "veryfast"), ("tune", "animation"), ("bf", "0")] }),
        color_matrix: YuvMatrix::Bt709,
        gop_size: 250,
        qmin: 1,
        ..Default::default()
    };
    let options = RenderOptions { media: Some(&media), default_font: "Geist", video_encoder_options, ..Default::default() };
    if gpu {
        // Skia and the encoder share the graphics card's memory, so no picture ever travels back.
        let card = SkiaVulkanCtx::new_shared_with_encoder(SIZE.0, SIZE.1)?;
        let pipeline = SkiaPipelineConfig { concurrency_policy: SkiaPipelineConcurrencyPolicy::MaxPerformance, ..Default::default() };
        render(out, &story, SkiaFFramesRenderer::new_vulkan(&card, pipeline)?, &options)?;
    } else {
        render(out, &story, CpuRenderingBackend::default(), &options)?;
    }
    Ok(())
}
