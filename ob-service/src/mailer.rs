// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Outbound email.
//!
//! Configured from a single `SMTP_URL`, so local Mailpit
//! (`smtp://localhost:1025`) and a real relay
//! (`smtps://user:pass@smtp.example.com`) differ only by env var. lettre's
//! `from_url` picks plaintext, STARTTLS or implicit TLS from the scheme.

use anyhow::Context as _;
use lettre::message::{Mailbox, MultiPart, SinglePart, header};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

pub struct Mailer {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
}

pub struct Outgoing {
    pub to: String,
    pub subject: String,
    pub text: String,
    pub html: String,
}

impl Mailer {
    pub fn from_config(smtp_url: &str, from: &str) -> anyhow::Result<Self> {
        let mut builder = AsyncSmtpTransport::<Tokio1Executor>::from_url(smtp_url)
            .with_context(|| format!("parsing SMTP_URL {smtp_url}"))?;

        // Mailpit accepts anything, but a real relay needs the credentials the
        // URL carried; from_url does not apply them itself.
        if let Ok(url) = url::Url::parse(smtp_url)
            && !url.username().is_empty()
        {
            builder = builder.credentials(Credentials::new(
                url.username().to_string(),
                url.password().unwrap_or_default().to_string(),
            ));
        }

        Ok(Self {
            transport: builder.build(),
            from: from
                .parse()
                .with_context(|| format!("parsing MAIL_FROM {from}"))?,
        })
    }

    /// Sends and returns the SMTP message id, which is recorded on the delivery
    /// row so a bounce can later be tied back to an attempt.
    pub async fn send(&self, mail: Outgoing) -> anyhow::Result<String> {
        let to: Mailbox = mail
            .to
            .parse()
            .with_context(|| format!("bad address {}", mail.to))?;

        let message = Message::builder()
            .from(self.from.clone())
            .to(to)
            .subject(mail.subject)
            .multipart(
                // Both parts, so a text-only client still gets a usable link.
                MultiPart::alternative()
                    .singlepart(
                        SinglePart::builder()
                            .header(header::ContentType::TEXT_PLAIN)
                            .body(mail.text),
                    )
                    .singlepart(
                        SinglePart::builder()
                            .header(header::ContentType::TEXT_HTML)
                            .body(mail.html),
                    ),
            )
            .context("building message")?;

        let response = self
            .transport
            .send(message)
            .await
            .context("sending message")?;
        Ok(response.message().collect::<Vec<_>>().join(" "))
    }
}

/// The invitation email. The link is a bare GET that mutates nothing --
/// corporate scanners prefetch URLs in email, so the landing page asks for an
/// explicit confirmation before exchanging the token.
pub fn invitation_email(to: &str, form_title: &str, link: &str, closes: Option<&str>) -> Outgoing {
    let deadline_text = closes
        .map(|c| format!("\n\nPlease complete it by {c}."))
        .unwrap_or_default();
    let deadline_html = closes
        .map(|c| format!("<p>Please complete it by {c}.</p>"))
        .unwrap_or_default();

    Outgoing {
        to: to.to_string(),
        subject: format!("Please complete: {form_title}"),
        text: format!(
            "You have been asked to complete \"{form_title}\".\n\n\
             Open this link to start:\n{link}\n\n\
             You can close the page and come back later; your answers are saved as you go.{deadline_text}\n"
        ),
        html: format!(
            "<p>You have been asked to complete <strong>{form_title}</strong>.</p>\
             <p><a href=\"{link}\">Open the form</a></p>\
             <p>You can close the page and come back later; your answers are saved as you go.</p>\
             {deadline_html}"
        ),
    }
}

/// The link somebody asked a public form for.
///
/// Worded for a request rather than an invitation, and it says what to do if
/// they did not ask: anyone can type anyone's address into a join form, so the
/// person reading this may be the one it was typed at.
pub fn join_email(to: &str, form_title: &str, link: &str) -> Outgoing {
    Outgoing {
        to: to.to_string(),
        subject: format!("Your link for {form_title}"),
        text: format!(
            "Here is the link you asked for to complete \"{form_title}\".\n\n\
             Open this link to start:\n{link}\n\n\
             You can close the page and come back later; your answers are saved as you go.\n\n\
             If you did not ask for this, ignore this email -- nothing happens unless the link is opened.\n"
        ),
        html: format!(
            "<p>Here is the link you asked for to complete <strong>{form_title}</strong>.</p>\
             <p><a href=\"{link}\">Open the form</a></p>\
             <p>You can close the page and come back later; your answers are saved as you go.</p>\
             <p>If you did not ask for this, ignore this email &mdash; nothing happens unless the link is opened.</p>"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Sends a real message through the local Mailpit from docker-compose and
    /// reads it back over Mailpit's API. Ignored by default so the suite does
    /// not depend on a container; run with `cargo test -- --ignored`.
    #[tokio::test]
    #[ignore = "requires the mailpit container from docker-compose.yml"]
    async fn delivers_an_invitation_to_mailpit() {
        let mailer =
            Mailer::from_config("smtp://localhost:1025", "Onboarding <no-reply@example.com>")
                .expect("configuring mailer");

        let marker = format!("probe-{}", uuid::Uuid::new_v4());
        let mail = invitation_email(
            &format!("{marker}@example.com"),
            "Engineering onboarding",
            "http://localhost:5787/f/TOKEN123",
            Some("1 December 2026"),
        );
        mailer.send(mail).await.expect("sending");

        let found: serde_json::Value = reqwest::get(format!(
            "http://localhost:8025/api/v1/search?query={marker}"
        ))
        .await
        .expect("querying mailpit")
        .json()
        .await
        .expect("parsing mailpit response");

        let messages = found["messages"].as_array().expect("messages array");
        assert_eq!(
            messages.len(),
            1,
            "expected exactly one message for {marker}"
        );
        assert_eq!(
            messages[0]["Subject"].as_str(),
            Some("Please complete: Engineering onboarding")
        );
    }
}
