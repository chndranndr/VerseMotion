//! The local supervisor supplies the bridge address on a private pipe, never argv.
use std::io::{self, BufRead};

pub fn read_session(input: impl BufRead) -> io::Result<(String, String)> {
    let mut line = String::new();
    input.take(256).read_line(&mut line)?;
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "invalid local Studio handshake");
    // Refuse missing terminators (including truncated or oversized messages) and noncanonical URLs.
    let value = line.strip_suffix('\n').ok_or_else(invalid)?;
    let host = "http://127.0.0.1:";
    let (port, token) = value
        .strip_prefix(host)
        .and_then(|v| v.split_once("/#session="))
        .ok_or_else(invalid)?;
    let p = port.parse::<u16>().map_err(|_| invalid())?;
    if p == 0
        || p.to_string() != port
        || token.len() != 48
        || !token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    Ok((value.to_owned(), format!("{host}{p}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_loopback_handshake() {
        let origin = "http://127.0.0.1:49152";
        let url = format!("{origin}/#session={}", "af".repeat(24));
        assert_eq!(
            read_session(format!("{url}\n").as_bytes()).unwrap(),
            (url, origin.to_owned())
        );
    }
    #[test]
    fn refuse_other_origins_paths_ports_and_invalid_tokens() {
        for prefix in [
            "http://localhost:1",
            "https://127.0.0.1:1",
            "http://evil:1",
            "http://127.0.0.1@evil:1",
            "http://127.0.0.1:65536",
            "http://127.0.0.1:0",
            "http://127.0.0.1:01",
            "http://127.0.0.1:1/a",
            "http://127.0.0.1:1/?bad",
        ] {
            assert!(
                read_session(format!("{prefix}/#session={}\n", "f".repeat(48)).as_bytes()).is_err()
            );
        }
        for token in [
            "f".repeat(47),
            "F".repeat(48),
            "x".repeat(48),
            "a".repeat(280),
        ] {
            assert!(
                read_session(format!("http://127.0.0.1:4/#session={token}\n").as_bytes()).is_err()
            );
        }
        assert!(
            read_session(format!("http://127.0.0.1:1/#session={}", "f".repeat(48)).as_bytes())
                .is_err()
        );
    }
}
