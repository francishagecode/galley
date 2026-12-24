//! Git's way to repositories on the web, for the Git in the Android app. Git
//! comes with one built on libcurl and OpenSSL; for Android those would have to
//! be built along with it and updated for each of their security fixes, so
//! this one uses the TLS library the rest of the app uses.
//!
//! Git runs it as `git-remote-https <remote> <url>` and talks to it over stdin
//! and stdout; `gitremote-helpers(7)` has the commands, `gitprotocol-http(5)`
//! what goes to the server. Only the "smart" protocol is here: every server
//! that's still around has it.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::process::{Child, Command, ExitCode, Stdio};

use base64::prelude::{Engine as _, BASE64_STANDARD};
use galley_android::web;
use ureq::http::Response;
use ureq::{Agent, Body, ResponseExt, SendBody};

/// Requests up to this size are sent whole; larger ones as they're made. The
/// same as Git's own http.postBuffer.
const POST_BUFFER: usize = 1 << 20;
const FLUSH: &[u8] = b"0000";
/// Tells Git that a response has ended.
const RESPONSE_END: &[u8] = b"0002";

/// A failure that has been said to Git, or a new one to say.
type Failed = String;
type Result<T, E = Failed> = std::result::Result<T, E>;

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    let (first, second) = (args.next(), args.next());
    let Some(url) = second.or(first) else {
        eprintln!("usage: git-remote-http <remote> [<url>]");
        return ExitCode::FAILURE;
    };
    match Remote::new(&url).serve() {
        Ok(()) => ExitCode::SUCCESS,
        // Git ended: there's no one to tell.
        Err(e) if e.is_empty() => ExitCode::FAILURE,
        Err(e) => {
            eprintln!("fatal: {e}");
            ExitCode::from(128)
        }
    }
}

struct Remote {
    agent: Agent,
    /// Without a user name, with a slash at the end. Changes when the server
    /// says the repository has moved.
    url: String,
    login: Option<Login>,
    /// From the address, for when there's no password in it.
    user: Option<String>,
    /// What the server has, for the commands after the one that asked.
    found: Option<Discovery>,
    /// Whether to ask for version 2 of the protocol, which only `connect` speaks.
    version_2: bool,
    options: Options,
}

struct Login {
    username: String,
    password: String,
    /// Whether the server took it.
    worked: bool,
}

#[derive(Default)]
struct Options {
    progress: bool,
    verbosity: i32,
    follow_tags: bool,
    cloning: bool,
    update_shallow: bool,
    dry_run: bool,
    atomic: bool,
    depth: Option<String>,
    force_with_lease: Vec<String>,
}

/// What a repository has, from its `info/refs`.
struct Discovery {
    service: &'static str,
    /// Packets, up to and with the flush at the end.
    data: Vec<u8>,
    version: u32,
}

impl Remote {
    fn new(url: &str) -> Self {
        let (url, user, password) = split_login(url);
        let login = match (&user, password) {
            (Some(username), Some(password)) => Some(Login {
                username: username.clone(),
                password,
                worked: false,
            }),
            _ => None,
        };
        let version = concat!("git/2.56.1 galley/", env!("CARGO_PKG_VERSION"));
        Self {
            agent: web::agent(version),
            url: if url.ends_with('/') { url } else { url + "/" },
            login,
            user,
            found: None,
            version_2: false,
            options: Options {
                progress: true,
                ..Options::default()
            },
        }
    }

    /// Answers Git's commands until it has no more.
    fn serve(&mut self) -> Result<()> {
        let mut input = BufReader::new(io::stdin());
        while let Some(line) = read_line(&mut input)? {
            let (command, rest) = line.split_once(' ').unwrap_or((&line, ""));
            match command {
                "" => return Ok(()),
                "capabilities" => say("stateless-connect\nfetch\noption\npush\n\n")?,
                "option" => {
                    let (name, value) = rest.split_once(' ').unwrap_or((rest, ""));
                    let known = self.options.set(name, value);
                    say(if known { "ok\n" } else { "unsupported\n" })?;
                }
                "stateless-connect" => {
                    if self.connect(rest, &mut input)? {
                        return Ok(());
                    }
                }
                "list" => self.list(rest == "for-push")?,
                "fetch" => {
                    let refs = batch(&line, "fetch ", &mut input)?;
                    self.fetch(&refs)?;
                }
                "push" => {
                    let refs = batch(&line, "push ", &mut input)?;
                    self.push(&refs)?;
                }
                _ => return Err(format!("unknown command '{line}' from Git")),
            }
        }
        Ok(())
    }

    // --- The commands ------------------------------------------------------

    /// Version 2 of the protocol: Git writes requests and reads responses as
    /// if it were connected, and each goes to the server on its own. Returns
    /// whether the server has it; Git uses the other commands if not.
    fn connect(&mut self, service: &str, input: &mut impl BufRead) -> Result<bool> {
        self.version_2 = service == "git-upload-pack";
        if self.version_2 {
            let found = self.discover("git-upload-pack")?;
            self.version_2 = found.version == 2;
            self.found = Some(found);
        }
        let Some(found) = self.found.take_if(|_| self.version_2) else {
            say("fallback\n")?;
            return Ok(false);
        };
        say("\n")?;
        tell(&found.data)?;
        while let Some(request) = read_request(input)? {
            let response = self.post("git-upload-pack", request)?;
            copy(response, &mut io::stdout())?;
            tell(RESPONSE_END)?;
        }
        Ok(true)
    }

    fn list(&mut self, for_push: bool) -> Result<()> {
        let service = if for_push {
            "git-receive-pack"
        } else {
            "git-upload-pack"
        };
        let found = match self.found.take() {
            Some(found) if found.service == service => found,
            _ => self.discover(service)?,
        };
        let mut out = String::new();
        for (id, name, target) in found.refs() {
            // "refs/tags/v1^{}" is the commit a tag is on: not to be pushed to.
            if for_push && (!name.starts_with("refs/") || name.ends_with("^{}")) {
                continue;
            }
            match target {
                Some(target) => out.push_str(&format!("@{target} {name}\n")),
                None => out.push_str(&format!("{id} {name}\n")),
            }
        }
        self.found = Some(found);
        say(&(out + "\n"))
    }

    fn fetch(&mut self, refs: &[String]) -> Result<()> {
        let mut args = vec![
            "fetch-pack",
            "--stateless-rpc",
            "--stdin",
            "--lock-pack",
            "--thin",
        ];
        let depth = self.options.depth.as_ref().map(|n| format!("--depth={n}"));
        let flags = [
            (self.options.follow_tags, "--include-tag"),
            (self.options.cloning, "--cloning"),
            (self.options.update_shallow, "--update-shallow"),
            (!self.options.progress, "--no-progress"),
        ];
        args.extend(
            flags
                .into_iter()
                .filter(|(on, _)| *on)
                .map(|(_, flag)| flag),
        );
        args.extend(depth.as_deref());
        let url = self.url.clone();
        args.push(&url);
        let mut wanted = Vec::new();
        for line in refs {
            packet(&mut wanted, format!("{line}\n").as_bytes());
        }
        let result = self.exchange("git-upload-pack", &args, wanted)?;
        tell(&result)?;
        say("\n")
    }

    fn push(&mut self, refs: &[String]) -> Result<()> {
        let mut args = vec!["send-pack", "--stateless-rpc", "--helper-status", "--thin"];
        let flags = [
            (self.options.dry_run, "--dry-run"),
            (self.options.atomic, "--atomic"),
            (self.options.verbosity <= 0, "--quiet"),
            (self.options.progress, "--progress"),
            (!self.options.progress, "--no-progress"),
        ];
        args.extend(
            flags
                .into_iter()
                .filter(|(on, _)| *on)
                .map(|(_, flag)| flag),
        );
        let leases: Vec<_> = self
            .options
            .force_with_lease
            .iter()
            .map(|lease| format!("--force-with-lease={lease}"))
            .collect();
        args.extend(leases.iter().map(String::as_str));
        let url = self.url.clone();
        args.extend([&url, "--stdin"]);
        let mut wanted = Vec::new();
        for line in refs {
            packet(&mut wanted, format!("{line}\n").as_bytes());
        }
        let result = self.exchange("git-receive-pack", &args, wanted)?;
        tell(&result)?;
        say("\n")
    }

    /// Lets one of Git's own commands do the work, carrying its requests to the
    /// server and the responses back. Returns what it prints at the end.
    fn exchange(
        &mut self,
        service: &'static str,
        args: &[&str],
        mut start: Vec<u8>,
    ) -> Result<Vec<u8>> {
        let found = match self.found.take() {
            Some(found) if found.service == service => found,
            _ => self.discover(service)?,
        };
        let mut child = Command::new("git")
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("could not run git {}: {e}", args[0]))?;
        let done = self.carry(service, &mut child, {
            start.extend_from_slice(FLUSH);
            start.extend_from_slice(&found.data);
            start
        });
        if done.is_err() {
            let _ = child.kill();
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        let result = done?;
        // Refs the server turned down are in `result`, for Git to tell.
        if !status.success() && result.is_empty() {
            return Err(String::new());
        }
        Ok(result)
    }

    fn carry(&mut self, service: &str, child: &mut Child, start: Vec<u8>) -> Result<Vec<u8>> {
        let ended = |_: io::Error| String::new(); // and said why
        let mut to_git = child.stdin.take().expect("piped");
        let mut from_git = BufReader::new(child.stdout.take().expect("piped"));
        to_git.write_all(&start).map_err(ended)?;
        loop {
            // Each request is packets up to a flush; none at all means it's done.
            let mut payload = Payload::new(from_git);
            let mut body = Vec::new();
            (&mut payload)
                .take(POST_BUFFER as u64)
                .read_to_end(&mut body)
                .map_err(ended)?;
            if body.is_empty() {
                from_git = payload.input;
                break;
            }
            let response = if payload.done {
                from_git = payload.input;
                self.post(service, body)?
            } else {
                // It can't be sent twice, so the server has to agree first.
                self.post(service, FLUSH.to_vec())?;
                let (whole, returned) = Returned::new(payload);
                let response = self.send(
                    service,
                    SendBody::from_owned_reader(io::Cursor::new(body).chain(whole)),
                )?;
                let response = self.check(response)?;
                from_git = returned
                    .recv()
                    .map_err(|_| String::from("the server didn't take all of it"))?
                    .input;
                response
            };
            copy(response, &mut to_git)?;
        }
        drop(to_git);
        let mut result = Vec::new();
        from_git.read_to_end(&mut result).map_err(ended)?;
        Ok(result)
    }

    // --- The server ----------------------------------------------------------

    fn discover(&mut self, service: &'static str) -> Result<Discovery> {
        let query = format!("info/refs?service={service}");
        let response = self.signed_in(Some(&query), |remote| {
            let mut request = remote
                .agent
                .get(format!("{}{query}", remote.url))
                .header("Pragma", "no-cache");
            if remote.version_2 {
                request = request.header("Git-Protocol", "version=2");
            }
            if let Some(login) = &remote.login {
                request = request.header("Authorization", login.header());
            }
            request.call()
        })?;
        let mut data = Vec::new();
        self.check(response)?
            .into_body()
            .into_reader()
            .read_to_end(&mut data)
            .map_err(|e| self.unreachable(&web::describe_io(&e)))?;
        Discovery::parse(service, data).map_err(|e| format!("{}info/refs {e}", self.url))
    }

    fn post(&mut self, service: &str, body: Vec<u8>) -> Result<Response<Body>> {
        let response = self.signed_in(None, |remote| remote.request(service).send(&body[..]))?;
        self.check(response)
    }

    fn send(&mut self, service: &str, body: SendBody) -> Result<Response<Body>> {
        let request = self.request(service);
        request
            .send(body)
            .map_err(|e| self.unreachable(&web::describe(&e)))
    }

    fn request(&self, service: &str) -> ureq::RequestBuilder<ureq::typestate::WithBody> {
        let mut request = self
            .agent
            .post(format!("{}{service}", self.url))
            .header("Content-Type", format!("application/x-{service}-request"))
            .header("Accept", format!("application/x-{service}-result"));
        if self.version_2 {
            request = request.header("Git-Protocol", "version=2");
        }
        if let Some(login) = &self.login {
            request = request.header("Authorization", login.header());
        }
        // A request that went elsewhere halfway wouldn't be this one.
        request.config().max_redirects(0).build()
    }

    /// Makes a request, and again with a user name and password from Git's
    /// credential helpers if the server asks who it is. `query` is what the
    /// address ends with, to learn from where it ended up whether the
    /// repository has moved.
    fn signed_in(
        &mut self,
        query: Option<&str>,
        request: impl Fn(&Self) -> Result<Response<Body>, ureq::Error>,
    ) -> Result<Response<Body>> {
        loop {
            let response = request(self).map_err(|e| self.unreachable(&web::describe(&e)))?;
            let at = response.get_uri().to_string();
            if let Some(base) = query.and_then(|query| at.strip_suffix(query)) {
                self.move_to(base)?;
            }
            if response.status() != 401 {
                if let Some(login) = &mut self.login {
                    if !login.worked && response.status().is_success() {
                        login.worked = true;
                        let _ = self.credential("approve");
                    }
                }
                return Ok(response);
            }
            if let Some(login) = &self.login {
                if !login.worked {
                    let _ = self.credential("reject");
                }
                return Err(format!("Authentication failed for '{}'", self.url));
            }
            self.login = Some(
                self.credential("fill")?
                    .ok_or_else(|| format!("could not read Username for '{}'", self.url))?,
            );
        }
    }

    fn move_to(&mut self, base: &str) -> Result<()> {
        if base == self.url {
            return Ok(());
        }
        if self.url.starts_with("https:") && !base.starts_with("https:") {
            return Err(self.unreachable(&format!("it leads to {base}, which isn't secure")));
        }
        eprintln!("warning: redirecting to {base}");
        self.url = base.into();
        Ok(())
    }

    /// Runs `git credential`: "fill" gets a login, "approve" and "reject" tell
    /// the helpers how it went.
    fn credential(&self, action: &str) -> Result<Option<Login>> {
        let (protocol, rest) = self.url.split_once("://").unwrap_or(("https", &self.url));
        let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
        let mut ask = format!(
            "protocol={protocol}\nhost={host}\npath={}\n",
            path.trim_end_matches('/')
        );
        match &self.login {
            Some(login) => ask.push_str(&format!(
                "username={}\npassword={}\n",
                login.username, login.password
            )),
            None => {
                if let Some(user) = &self.user {
                    ask.push_str(&format!("username={user}\n"));
                }
            }
        }
        ask.push('\n');
        let mut child = Command::new("git")
            .args(["credential", action])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("could not run git credential: {e}"))?;
        let _ = child.stdin.take().expect("piped").write_all(ask.as_bytes());
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        if !output.status.success() {
            return if action == "fill" {
                Err(String::new()) // it has said why
            } else {
                Ok(None)
            };
        }
        let answer = String::from_utf8_lossy(&output.stdout);
        let value = |name: &str| {
            answer
                .lines()
                .find_map(|line| Some(line.strip_prefix(name)?.strip_prefix('=')?.to_owned()))
        };
        Ok(value("username")
            .zip(value("password"))
            .map(|(username, password)| Login {
                username,
                password,
                worked: false,
            }))
    }

    /// The response, if it's what was asked for.
    fn check(&self, mut response: Response<Body>) -> Result<Response<Body>> {
        let status = response.status().as_u16();
        if (200..300).contains(&status) {
            return Ok(response);
        }
        // Servers say why in words, such as who may not push here.
        if response.body().mime_type() == Some("text/plain") {
            let reason = response
                .body_mut()
                .with_config()
                .limit(4096)
                .read_to_string();
            for line in reason.unwrap_or_default().lines() {
                eprintln!("remote: {line}");
            }
        }
        Err(match status {
            404 => format!("repository '{}' not found", self.url),
            _ => self.unreachable(&format!("The requested URL returned error: {status}")),
        })
    }

    fn unreachable(&self, why: &str) -> Failed {
        format!("unable to access '{}': {why}", self.url)
    }
}

impl Login {
    fn header(&self) -> String {
        let login = format!("{}:{}", self.username, self.password);
        format!("Basic {}", BASE64_STANDARD.encode(login))
    }
}

impl Options {
    /// Whether it's an option there is here.
    fn set(&mut self, name: &str, value: &str) -> bool {
        let on = value == "true";
        match name {
            "progress" => self.progress = on,
            "verbosity" => self.verbosity = value.parse().unwrap_or(1),
            "followtags" => self.follow_tags = on,
            "cloning" => self.cloning = on,
            "update-shallow" => self.update_shallow = on,
            "dry-run" => self.dry_run = on,
            "atomic" => self.atomic = on,
            "depth" => self.depth = Some(value.into()),
            "cas" => self.force_with_lease.push(value.into()),
            _ => return false,
        }
        true
    }
}

impl Discovery {
    fn parse(service: &'static str, data: Vec<u8>) -> Result<Self> {
        let mut rest = &data[..];
        let first = read_packet(&mut rest).ok().flatten();
        // "# service=git-upload-pack" and a flush, which version 2 may leave out.
        let start = match &first {
            Some(line) if line.starts_with(b"# service=") => {
                match read_packet(&mut rest) {
                    Ok(None) => {}
                    _ => return Err("not valid: is this a git repository?".into()),
                }
                data.len() - rest.len()
            }
            Some(line) if line.starts_with(b"version 2") => 0,
            _ => return Err("not valid: is this a git repository?".into()),
        };
        let data = data[start..].to_vec();
        let first = read_packet(&mut &data[..])
            .map_err(|e| format!("not valid: {e}"))?
            .unwrap_or_default();
        if let Some(message) = first.strip_prefix(b"ERR ") {
            let message = String::from_utf8_lossy(message);
            return Err(format!("remote error: {}", message.trim_end()));
        }
        let version = match first.strip_prefix(b"version ") {
            Some([b'2', ..]) => 2,
            Some(_) => 1,
            None => 0,
        };
        Ok(Self {
            service,
            data,
            version,
        })
    }

    /// `(id, name, what it stands for)`: the last for HEAD, which is a branch.
    fn refs(&self) -> Vec<(String, String, Option<String>)> {
        let mut out: Vec<(String, String, Option<String>)> = Vec::new();
        let mut head = None;
        let mut rest = &self.data[..];
        while let Ok(Some(packet)) = read_packet(&mut rest) {
            let line = String::from_utf8_lossy(&packet).into_owned();
            let (line, can) = line.split_once('\0').unwrap_or((&line, ""));
            for word in can.split_whitespace() {
                if let Some(target) = word.strip_prefix("symref=HEAD:") {
                    head = Some(target.to_owned());
                }
            }
            let Some((id, name)) = line.trim_end().split_once(' ') else {
                continue;
            };
            let is_id = id.len() >= 40 && id.bytes().all(|b| b.is_ascii_hexdigit());
            // ".have" is a commit the server has from elsewhere, and
            // "capabilities^{}" stands for having no refs.
            if !is_id || name == ".have" || name == "capabilities^{}" {
                continue;
            }
            out.push((id.into(), name.into(), None));
        }
        for (_, name, target) in &mut out {
            if name == "HEAD" {
                *target = head.take();
            }
        }
        out
    }
}

// --- Packets ----------------------------------------------------------------

/// Adds a packet: its length, in four hexadecimal digits, and then `data`.
fn packet(out: &mut Vec<u8>, data: &[u8]) {
    out.extend_from_slice(format!("{:04x}", data.len() + 4).as_bytes());
    out.extend_from_slice(data);
}

/// The length a packet starts with; `None` at the end of `input`.
fn read_length(input: &mut impl Read) -> io::Result<Option<usize>> {
    let mut digits = [0; 4];
    let mut have = 0;
    while have < 4 {
        match input.read(&mut digits[have..])? {
            0 if have == 0 => return Ok(None),
            0 => return Err(io::ErrorKind::UnexpectedEof.into()),
            n => have += n,
        }
    }
    std::str::from_utf8(&digits)
        .ok()
        .and_then(|digits| usize::from_str_radix(digits, 16).ok())
        .map(Some)
        .ok_or_else(|| io::Error::other("bad line length"))
}

/// A packet's data, or `None` for a flush.
fn read_packet(input: &mut impl Read) -> io::Result<Option<Vec<u8>>> {
    match read_length(input)? {
        None => Err(io::ErrorKind::UnexpectedEof.into()),
        Some(0) => Ok(None),
        Some(length) => {
            let mut data = vec![0; length.saturating_sub(4)];
            input.read_exact(&mut data)?;
            Ok(Some(data))
        }
    }
}

/// The packets of a request, up to and with the flush that ends it, as they
/// are; `None` when there are no more.
fn read_request(input: &mut impl Read) -> Result<Option<Vec<u8>>> {
    let ended = |_: io::Error| String::new();
    let mut out = Vec::new();
    loop {
        let Some(length) = read_length(input).map_err(ended)? else {
            return if out.is_empty() {
                Ok(None)
            } else {
                Err(String::new())
            };
        };
        out.extend_from_slice(format!("{length:04x}").as_bytes());
        if length == 0 {
            return Ok(Some(out));
        }
        let start = out.len();
        out.resize(start + length.saturating_sub(4), 0);
        input.read_exact(&mut out[start..]).map_err(ended)?;
    }
}

/// Reads what's in the packets of a request, up to the flush that ends it.
struct Payload<R> {
    input: R,
    left: usize,
    done: bool,
}

impl<R: Read> Payload<R> {
    fn new(input: R) -> Self {
        Self {
            input,
            left: 0,
            done: false,
        }
    }
}

impl<R: Read> Read for Payload<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        while self.left == 0 && !self.done {
            match read_length(&mut self.input)? {
                None | Some(0) => self.done = true,
                Some(length) => self.left = length.saturating_sub(4),
            }
        }
        if self.done || buffer.is_empty() {
            return Ok(0);
        }
        let most = buffer.len().min(self.left);
        let n = self.input.read(&mut buffer[..most])?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        self.left -= n;
        Ok(n)
    }
}

/// A reader to give away (a request's body belongs to the request) that comes
/// back once it's been read to its end.
struct Returned<R> {
    reader: Option<R>,
    back: std::sync::mpsc::Sender<R>,
}

impl<R: Read> Returned<R> {
    fn new(reader: R) -> (Self, std::sync::mpsc::Receiver<R>) {
        let (back, returned) = std::sync::mpsc::channel();
        let reader = Some(reader);
        (Self { reader, back }, returned)
    }
}

impl<R: Read> Read for Returned<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let Some(reader) = &mut self.reader else {
            return Ok(0);
        };
        let n = reader.read(buffer)?;
        if n == 0 && !buffer.is_empty() {
            if let Some(reader) = self.reader.take() {
                let _ = self.back.send(reader);
            }
        }
        Ok(n)
    }
}

// --- Talking to Git ---------------------------------------------------------

fn tell(data: &[u8]) -> Result<()> {
    let mut out = io::stdout().lock();
    out.write_all(data)
        .and_then(|_| out.flush())
        .map_err(|_| String::new())
}

fn say(text: &str) -> Result<()> {
    tell(text.as_bytes())
}

/// A line without its end, or `None` when there are no more.
fn read_line(input: &mut impl BufRead) -> Result<Option<String>> {
    let mut line = String::new();
    match input.read_line(&mut line) {
        Ok(0) => Ok(None),
        Ok(_) => Ok(Some(line.trim_end_matches('\n').into())),
        Err(e) => Err(e.to_string()),
    }
}

/// `fetch` and `push` come several at a time, up to an empty line. Returns what
/// follows the command in each.
fn batch(first: &str, command: &str, input: &mut impl BufRead) -> Result<Vec<String>> {
    let mut out = vec![first.strip_prefix(command).unwrap_or_default().to_owned()];
    while let Some(line) = read_line(input)? {
        if line.is_empty() {
            break;
        }
        match line.strip_prefix(command) {
            Some(rest) => out.push(rest.into()),
            None => return Err(format!("'{line}' in the middle of '{command}'")),
        }
    }
    Ok(out)
}

fn copy(response: Response<Body>, to: &mut impl Write) -> Result<()> {
    let mut reader = response.into_body().into_reader();
    let mut buffer = vec![0; 64 << 10];
    loop {
        let n = reader
            .read(&mut buffer)
            .map_err(|e| format!("RPC failed; {}", web::describe_io(&e)))?;
        if n == 0 {
            return to.flush().map_err(|_| String::new());
        }
        to.write_all(&buffer[..n]).map_err(|_| String::new())?;
        to.flush().map_err(|_| String::new())?;
    }
}

/// `https://user:password@host/path` → the address without them, and them.
fn split_login(url: &str) -> (String, Option<String>, Option<String>) {
    let Some((protocol, rest)) = url.split_once("://") else {
        return (url.into(), None, None);
    };
    let end = rest.find('/').unwrap_or(rest.len());
    let Some((login, host)) = rest[..end].rsplit_once('@') else {
        return (url.into(), None, None);
    };
    let plain = format!("{protocol}://{host}{}", &rest[end..]);
    let (user, password) = match login.split_once(':') {
        Some((user, password)) => (user, Some(web::decode(password))),
        None => (login, None),
    };
    (plain, Some(web::decode(user)), password)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_login_out_of_an_address() {
        let split = |url| {
            let (url, user, password) = split_login(url);
            (url, user.unwrap_or_default(), password.unwrap_or_default())
        };
        let same = |url: &str| (url.to_owned(), String::new(), String::new());
        assert_eq!(split("https://x.org/a@b"), same("https://x.org/a@b"));
        assert_eq!(
            split("https://ada:p%40ss@x.org/a.git"),
            ("https://x.org/a.git".into(), "ada".into(), "p@ss".into())
        );
        assert_eq!(
            split("https://ada@x.org:8080/a"),
            ("https://x.org:8080/a".into(), "ada".into(), String::new())
        );
    }

    #[test]
    fn reads_what_a_repository_has() {
        let id = "1".repeat(40);
        let mut data = Vec::new();
        packet(&mut data, b"# service=git-upload-pack\n");
        data.extend_from_slice(FLUSH);
        let first = format!("{id} HEAD\0thin-pack symref=HEAD:refs/heads/main agent=x\n");
        packet(&mut data, first.as_bytes());
        packet(&mut data, format!("{id} refs/heads/main\n").as_bytes());
        packet(&mut data, format!("{id} .have\n").as_bytes());
        data.extend_from_slice(FLUSH);
        let found = Discovery::parse("git-upload-pack", data).unwrap();
        assert_eq!(found.version, 0);
        assert_eq!(
            found.refs(),
            [
                (id.clone(), "HEAD".into(), Some("refs/heads/main".into())),
                (id, "refs/heads/main".into(), None),
            ]
        );
        assert!(Discovery::parse("git-upload-pack", b"<html>".to_vec()).is_err());
    }

    #[test]
    fn reads_requests() {
        let mut data = Vec::new();
        packet(&mut data, b"one");
        packet(&mut data, b"two");
        data.extend_from_slice(FLUSH);
        data.extend_from_slice(b"rest");
        let mut input = &data[..];
        let mut payload = Payload::new(&mut input);
        let mut text = String::new();
        payload.read_to_string(&mut text).unwrap();
        assert!(payload.done);
        assert_eq!((text.as_str(), input), ("onetwo", &b"rest"[..]));
        let request = read_request(&mut &data[..]).unwrap().unwrap();
        assert_eq!(request, data[..data.len() - 4]);
    }
}
