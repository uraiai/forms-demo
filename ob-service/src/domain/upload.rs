// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! What a `file` question will accept.
//!
//! Pure rules, so the awkward parts -- an HTML `accept` list, a filename that
//! arrived from a browser -- are testable without a request or a bucket. The
//! handler in `routes::participant` applies these before a single byte reaches
//! storage.

use super::schema::{FieldKind, FormSchema};
use super::validate::SchemaIssue;

/// The constraints a particular file question puts on an upload, read from the
/// version the participant was actually served.
#[derive(Debug, Clone, Copy)]
pub struct FileRules<'a> {
    pub accept: &'a [String],
    pub max_size_bytes: Option<u32>,
    pub max_files: u32,
}

/// Finds a file question in the schema.
///
/// `None` covers both "no such field" and "that field is not a file question",
/// which the caller reports identically: a client asking to attach a file to a
/// date question is confused in a way no message will fix.
pub fn file_rules<'a>(schema: &'a FormSchema, field_id: &str) -> Option<FileRules<'a>> {
    schema
        .sections
        .iter()
        .flat_map(|section| &section.fields)
        .find(|field| field.id == field_id)
        .and_then(|field| match &field.kind {
            FieldKind::File {
                accept,
                max_size_bytes,
                max_files,
            } => Some(FileRules {
                accept,
                max_size_bytes: *max_size_bytes,
                max_files: *max_files,
            }),
            _ => None,
        })
}

/// Checks one upload against a question's rules.
///
/// `already` is how many files that question already holds for this submission,
/// so the count is enforced against storage rather than against whatever the
/// client believes.
pub fn check_upload(
    rules: &FileRules<'_>,
    field_id: &str,
    filename: &str,
    content_type: &str,
    size: usize,
    already: i64,
    hard_limit: usize,
) -> Option<SchemaIssue> {
    let path = format!("/{field_id}");

    if size == 0 {
        return Some(SchemaIssue::new(path, "that file is empty"));
    }

    // The service-wide ceiling always wins: a field asking for 500 MB does not
    // get to override what this deployment will hold.
    let limit = rules
        .max_size_bytes
        .map_or(hard_limit, |field| (field as usize).min(hard_limit));
    if size > limit {
        return Some(SchemaIssue::new(
            path,
            format!("that file is larger than {}", human_size(limit)),
        ));
    }

    if already >= rules.max_files as i64 {
        return Some(SchemaIssue::new(
            path,
            match rules.max_files {
                1 => {
                    "only one file can be attached here — remove the current one first".to_string()
                }
                n => format!("at most {n} files can be attached here"),
            },
        ));
    }

    if !accepts(rules.accept, filename, content_type) {
        return Some(SchemaIssue::new(
            path,
            format!(
                "that file type is not accepted ({})",
                rules.accept.join(", ")
            ),
        ));
    }

    None
}

/// Matches a file against an HTML-style `accept` list.
///
/// The three forms a form builder can type are all supported, because they are
/// the three the `accept` attribute defines: `.pdf`, `image/*` and
/// `application/pdf`. An empty list accepts anything.
pub fn accepts(accept: &[String], filename: &str, content_type: &str) -> bool {
    if accept.is_empty() {
        return true;
    }

    let filename = filename.to_ascii_lowercase();
    let content_type = content_type.to_ascii_lowercase();
    // `text/csv; charset=utf-8` must still match `text/csv`.
    let content_type = content_type.split(';').next().unwrap_or_default().trim();

    accept.iter().any(|entry| {
        let entry = entry.trim().to_ascii_lowercase();
        match entry.strip_suffix("/*") {
            Some(prefix) => content_type.starts_with(&format!("{prefix}/")),
            None if entry.starts_with('.') => filename.ends_with(&entry),
            None => content_type == entry,
        }
    })
}

/// Reduces a browser-supplied filename to something safe to store and to echo
/// back in a `Content-Disposition` header.
///
/// The name is **data**, never a path: the object key is generated separately,
/// so nothing here can escape a directory. What this protects against is a
/// header injection via a quote or a newline, and an unreadable name.
pub fn sanitize_filename(raw: &str) -> String {
    // Both separators, because a Windows browser sends the whole path in some
    // older multipart implementations.
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw).trim();

    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| match c {
            '"' | '\'' | '\\' | '/' | '\0' => '_',
            c => c,
        })
        .take(200)
        .collect();

    let cleaned = cleaned.trim().trim_matches('.').trim().to_string();
    if cleaned.is_empty() {
        "file".to_string()
    } else {
        cleaned
    }
}

fn human_size(bytes: usize) -> String {
    const MB: usize = 1024 * 1024;
    const KB: usize = 1024;

    if bytes >= MB {
        format!("{} MB", bytes / MB)
    } else {
        format!("{} KB", bytes.max(KB) / KB)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accept(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn an_empty_accept_list_takes_anything() {
        assert!(accepts(&[], "cv.pdf", "application/pdf"));
        assert!(accepts(&[], "odd", "application/octet-stream"));
    }

    #[test]
    fn extensions_mime_types_and_wildcards_all_match() {
        assert!(accepts(
            &accept([".pdf"].as_slice()),
            "CV.PDF",
            "application/pdf"
        ));
        assert!(accepts(
            &accept(["image/*"].as_slice()),
            "me.png",
            "image/png"
        ));
        assert!(accepts(
            &accept(["application/pdf"].as_slice()),
            "cv",
            "application/pdf"
        ));
    }

    #[test]
    fn a_charset_parameter_does_not_break_a_mime_match() {
        assert!(accepts(
            &accept(["text/csv"].as_slice()),
            "rows.csv",
            "text/csv; charset=utf-8"
        ));
    }

    #[test]
    fn a_file_outside_the_list_is_rejected() {
        assert!(!accepts(
            &accept([".pdf", "image/*"].as_slice()),
            "notes.txt",
            "text/plain"
        ));
        // `image/*` must not match `image-something/x`.
        assert!(!accepts(
            &accept(["image/*"].as_slice()),
            "x",
            "imagefoo/bar"
        ));
    }

    #[test]
    fn a_filename_is_reduced_to_its_basename_and_stripped_of_quotes() {
        assert_eq!(sanitize_filename("../../etc/passwd"), "passwd");
        assert_eq!(sanitize_filename(r"C:\Users\ada\CV.pdf"), "CV.pdf");
        // A quote or a newline here would be a Content-Disposition injection.
        assert_eq!(sanitize_filename("we\"ird\nname.txt"), "we_irdname.txt");
        assert_eq!(sanitize_filename("   "), "file");
        assert_eq!(sanitize_filename("....."), "file");
    }

    fn rules<'a>(accept: &'a [String], max_size: Option<u32>, max_files: u32) -> FileRules<'a> {
        FileRules {
            accept,
            max_size_bytes: max_size,
            max_files,
        }
    }

    #[test]
    fn the_service_ceiling_beats_a_generous_field() {
        let none = accept(&[]);
        let issue = check_upload(
            &rules(&none, Some(500 * 1024 * 1024), 3),
            "fld_aaaaaaaa",
            "big.bin",
            "application/octet-stream",
            20 * 1024 * 1024,
            0,
            10 * 1024 * 1024,
        );
        assert!(issue.unwrap().message.contains("larger than 10 MB"));
    }

    #[test]
    fn a_field_stricter_than_the_ceiling_still_applies() {
        let none = accept(&[]);
        let issue = check_upload(
            &rules(&none, Some(1024), 3),
            "fld_aaaaaaaa",
            "small.bin",
            "application/octet-stream",
            4096,
            0,
            10 * 1024 * 1024,
        );
        assert!(issue.unwrap().message.contains("larger than 1 KB"));
    }

    #[test]
    fn max_files_counts_what_is_already_stored() {
        let none = accept(&[]);
        let full = check_upload(
            &rules(&none, None, 1),
            "fld_aaaaaaaa",
            "second.pdf",
            "application/pdf",
            10,
            1,
            10 * 1024 * 1024,
        );
        assert!(full.unwrap().message.contains("only one file"));

        let room = check_upload(
            &rules(&none, None, 3),
            "fld_aaaaaaaa",
            "x.pdf",
            "application/pdf",
            10,
            2,
            1024,
        );
        assert!(room.is_none());
    }

    #[test]
    fn an_empty_file_is_refused_before_anything_else() {
        let none = accept(&[]);
        let issue = check_upload(
            &rules(&none, None, 3),
            "fld_aaaaaaaa",
            "empty.pdf",
            "application/pdf",
            0,
            0,
            1024,
        );
        assert!(issue.unwrap().message.contains("empty"));
    }
}
