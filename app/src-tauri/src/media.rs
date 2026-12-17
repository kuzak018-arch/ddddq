//! GSMTC on a blocking MTA worker. Volume belongs to the per-process WASAPI service.
use serde_json::{Value, json};

#[cfg(windows)]
mod native {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use std::{
        hash::{DefaultHasher, Hash, Hasher},
        sync::OnceLock,
    };
    use windows::{
        Media::Control::{
            GlobalSystemMediaTransportControlsSession as Session,
            GlobalSystemMediaTransportControlsSessionManager as Manager,
            GlobalSystemMediaTransportControlsSessionMediaProperties as Properties,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
        },
        Storage::Streams::DataReader,
        Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
        core::Result,
    };

    static MANAGER: OnceLock<Manager> = OnceLock::new();

    fn manager() -> Result<&'static Manager> {
        if let Some(m) = MANAGER.get() {
            return Ok(m);
        }
        let m = Manager::RequestAsync()?.join()?;
        Ok(MANAGER.get_or_init(|| m))
    }

    fn source(app: &str, title: &str, artist: &str) -> &'static str {
        let text = format!("{app} {title} {artist}").to_lowercase();
        for (key, name) in [
            ("soundcloud", "SoundCloud"),
            ("spotify", "Spotify"),
            ("yandex", "Яндекс Музыка"),
            ("chrome", "Chrome"),
            ("edge", "Edge"),
            ("firefox", "Firefox"),
            ("brave", "Brave"),
            ("opera", "Opera"),
            ("vlc", "VLC"),
        ] {
            if text.contains(key) {
                return name;
            }
        }
        "Медиа"
    }

    struct Track {
        session: Session,
        props: Properties,
        app: String,
        title: String,
        artist: String,
        album: String,
        status: Status,
        source: &'static str,
    }

    fn selected() -> Result<Option<Track>> {
        let m = manager()?;
        let current = m.GetCurrentSession().ok();
        let sessions = m.GetSessions()?;
        let mut best = None;
        let mut score = None;
        for i in 0..sessions.Size()? {
            let Ok(session) = sessions.GetAt(i) else {
                continue;
            };
            let Ok(status) = session.GetPlaybackInfo().and_then(|v| v.PlaybackStatus()) else {
                continue;
            };
            let Ok(props) = session
                .TryGetMediaPropertiesAsync()
                .and_then(|op| op.join())
            else {
                continue;
            };
            let app = session
                .SourceAppUserModelId()
                .unwrap_or_default()
                .to_string();
            let title = props.Title().unwrap_or_default().to_string();
            let artist = props.Artist().unwrap_or_default().to_string();
            let album = props.AlbumTitle().unwrap_or_default().to_string();
            let source = source(&app, &title, &artist);
            let priority = (
                status == Status::Playing,
                source == "SoundCloud",
                !title.is_empty(),
                current.as_ref() == Some(&session),
            );
            if score.is_none_or(|old| priority > old) {
                score = Some(priority);
                best = Some(Track {
                    session,
                    props,
                    app,
                    title,
                    artist,
                    album,
                    status,
                    source,
                });
            }
        }
        Ok(best)
    }

    fn thumbnail(props: &Properties) -> Result<String> {
        let stream = props.Thumbnail()?.OpenReadAsync()?.join()?;
        let size = stream.Size()?;
        if !(1..=2_097_152).contains(&size) {
            return Ok(String::new());
        }
        let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
        let count = reader.LoadAsync(size as u32)?.join()?;
        if count as u64 != size {
            return Ok(String::new());
        }
        let mut bytes = vec![0; count as usize];
        reader.ReadBytes(&mut bytes)?;
        let mime = if bytes.starts_with(b"\x89PNG") {
            "png"
        } else if bytes.starts_with(b"RIFF") {
            "webp"
        } else if bytes.starts_with(b"GIF") {
            "gif"
        } else {
            "jpeg"
        };
        Ok(format!(
            "data:image/{mime};base64,{}",
            STANDARD.encode(bytes)
        ))
    }

    pub fn now(known: Option<String>) -> Result<Value> {
        let Some(t) = selected()? else {
            return Ok(
                json!({"available": false, "playing": false, "title": "", "artist": "", "source": ""}),
            );
        };
        let mut hash = DefaultHasher::new();
        (&t.app, &t.title, &t.artist, &t.album).hash(&mut hash);
        let key = format!("{:x}", hash.finish());
        let mut result = json!({
            "available": true, "playing": t.status == Status::Playing, "status": t.status.0,
            "app_id": t.app, "title": t.title, "artist": t.artist, "album": t.album,
            "source": t.source, "cover_hash": key
        });
        // The WebView only sends this key after successfully receiving the artwork.
        if known.as_ref() != Some(&key) {
            result["cover"] = Value::String(thumbnail(&t.props).unwrap_or_default());
        }
        Ok(result)
    }

    pub fn control(action: &str) -> Result<Value> {
        let Some(t) = selected()? else {
            return Ok(json!({"ok": false}));
        };
        let playing = t.status == Status::Playing;
        let (op, next) = match action {
            "play" => (t.session.TryPlayAsync()?, true),
            "pause" => (t.session.TryPauseAsync()?, false),
            "toggle" | "play_pause" => (t.session.TryTogglePlayPauseAsync()?, !playing),
            "next" => (t.session.TrySkipNextAsync()?, playing),
            "prev" => (t.session.TrySkipPreviousAsync()?, playing),
            _ => return Ok(json!({"ok": false})),
        };
        let ok = op.join()?;
        Ok(json!({"ok": ok, "playing": if ok {next} else {playing}}))
    }

    pub async fn run(
        job: impl FnOnce() -> Result<Value> + Send + 'static,
    ) -> std::result::Result<Value, String> {
        tauri::async_runtime::spawn_blocking(move || {
            // SAFETY: balanced on the same thread, including S_FALSE for an existing MTA.
            unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|e| e.to_string())?;
            let result = job().map_err(|e| e.to_string());
            unsafe { RoUninitialize() };
            result
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

#[tauri::command]
pub async fn media_now(known: Option<String>) -> Result<Value, String> {
    #[cfg(windows)]
    return native::run(move || native::now(known)).await;
    #[cfg(not(windows))]
    Err("GSMTC requires Windows".into())
}

#[tauri::command]
pub async fn media_control(action: String) -> Result<Value, String> {
    #[cfg(windows)]
    return native::run(move || native::control(&action)).await;
    #[cfg(not(windows))]
    Err("GSMTC requires Windows".into())
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    #[ignore = "requires an interactive Windows session with GSMTC"]
    fn read_gsmtc_without_controlling_playback() {
        let value = tauri::async_runtime::block_on(super::media_now(None)).unwrap();
        assert!(value["available"].is_boolean() && value["playing"].is_boolean());
        if value["available"] == true {
            for key in ["app_id", "title", "artist", "album", "source", "cover"] {
                assert!(value[key].is_string());
            }
            assert!(value["status"].is_number());
            let cover = value["cover"].as_str().unwrap();
            assert!(cover.is_empty() || cover.starts_with("data:image/"));
        }
    }
}
