# Who can read what

Plain answers about privacy on an OwnCord server. Every claim here is backed by
code and tests, listed in the [evidence page](architecture/trust-model-evidence.md).

## The short answer

| Who                                 | Text chat and files | Voice, video, screen share    |
| ----------------------------------- | ------------------- | ----------------------------- |
| You and the people in the channel   | Yes                 | Yes                           |
| Moderators, in channels they manage | Yes                 | Only if they join the call    |
| The person who runs the server      | **Yes**             | **No** (end-to-end encrypted) |
| Your network, or anyone in between  | No (encrypted)      | No                            |
| Other OwnCord servers               | No                  | No                            |

**If you trust the person who runs the server with your words, OwnCord keeps
everyone else out. If you do not trust them, do not type there.** There is no
company behind OwnCord that can see your data: each server is run by one
person or group.

## Text chat and files

The server stores messages, direct messages and files in plain form. It needs
to, so it can deliver messages to people who were offline, keep history,
search, moderate and make backups. Direct messages are stored the same way as
channel messages.

What the server never stores in plain form:

- **Passwords**: only a one-way hash.
- **Sign-in tokens**: only a hash.
- **Two-factor secrets**: encrypted with a key on the server.

Message text never goes into the log or the audit log.

An admin can create an incoming webhook for a text channel. Anything that holds
its secret address can post messages in that channel under the webhook's name,
marked as a bot, without signing in. That address is the only credential: the
server keeps just a hash of it, shows it once, and kills the old one the moment
an admin rotates or deletes the webhook. A webhook cannot read anything, and
it can notify everyone only when the admin switched that on.

Anyone can open an invite page, `https://<server>/invite/<code>`, without
signing in. It is the same static page for every code: it shows the server's
name (already public), never says whether a code is valid, and only helps the
visitor open the app or the browser client with that code filled in. The
page never passes a certificate fingerprint to the app: it may load over a
certificate nobody has checked yet, so the app's usual check stays.

Signing in with a QR code pairs two devices: one that is signed in and one that
is not. The code on its own signs nobody in. It works once, for two minutes, and
only introduces the two devices to each other. The new device then shows a
two-digit number, and the sign-in goes through only when somebody types that
number on the signed-in device. A wrong number ends it. Whoever scans the code a
signed-in device shows learns that account's username. Before that device shows a
code at all, it asks for the account password. The server keeps open codes in
memory only, as hashes.

**Only scan a code that is on a screen in front of you**, and never read the
number to somebody else: approving a sign-in gives that device your account.

## Voice, video and screen share

Calls are **end-to-end encrypted**. The key is made on a participant's computer
and shared only with the others in the call. The server passes the encrypted
sound and video along without ever having the key. A new key is made when
someone leaves, and again from time to time during the call.

If the server reports a stream as not encrypted, the app refuses to play it and
shows the call as **Unsecured**.

What encryption does **not** hide: who is in which call, when, and for how
long, or who is muted.

**The limit.** The server decides who is in a call. A server owner who
**changes the server's code** could add a hidden participant and receive the
call key. The app warns when a known person's key changes, but it cannot spot a
participant it has never seen before. So encryption protects you from an owner
who only looks at what the server stores, not from one who rewrites the
server.

**Checking someone's key.** Each device a person uses has its own key. The app
remembers each key the first time it sees it, up to five per person, and
trusts all of them. When a person shows up with a key the app has not seen for
them, you get a notice. A switch back to a key the app already remembers shows
no notice. Compare the safety number with that person another way (in person,
a call) to be sure. You can forget a key in the trusted keys panel.

## The connection

Everything between the app and the server is encrypted (TLS), unless the owner
turned TLS off without a proxy in front.

The first time you connect, the desktop app shows the server's certificate
fingerprint and asks you to trust it. **Compare it with the one the server
owner gives you another way** before you accept. After that, the app checks
every connection against it.

An invite link copied from **Invite people** in the app does this comparison
for you: it carries the fingerprint, and when you click it the app trusts that
server on first connect without asking, as long as the certificate matches.
So send the link through a channel you trust, like you would the fingerprint.

The code under **Add a phone** carries the fingerprint too. When you scan it, a
phone that never saw this server asks one question instead of two, and refuses
the server if its certificate is not the one in the code.

- A normal certificate renewal on a public domain is accepted without asking.
- Any other change shows a **Certificate Changed** warning. Ask the owner
  before you accept: it can also mean someone is listening in.
- The browser client cannot do this check. It trusts whatever the browser
  trusts, so a server that hosts it needs a proper certificate.

How owners set this up: [TLS and reverse proxies](hosting/tls-and-proxy.md).

## On disk

- **On the server**, the database, files and backups are **not encrypted**.
  Protect them with file permissions and disk encryption. Treat backups like
  the database itself.
- **On your computer**, the app keeps your sign-in and your voice key in the
  system keychain (Windows Credential Manager or the Linux keyring). If there
  is no keychain, it uses an encrypted file. Details:
  [credential-storage.md](credential-storage.md).

## What the server owner can and cannot do

**Can:**

- read, search, delete and back up any text or file
- see who is online, who is in which call, and each session's device and
  address
- ban, sign people out, change roles and settings (each is written to the
  audit log)

**Cannot:**

- listen to a call from what the server stores or relays
- see your password or reuse a sign-in token from the database
- give someone you already know a key your app has not seen for them without
  a notice
- read your messages on another OwnCord server

**Can, with effort:** someone with full access to the server machine can change
its code, database or settings. No protection survives that, not even call
encryption, as explained above.

## Lost access

- Your **recovery kit** gets you back in when your password and devices are
  gone. The server keeps only a check value, so it cannot show it again. Keep
  it offline.
- The **server owner** can issue a one-time recovery code after checking who
  you are outside OwnCord. Nobody else can reset your password.
- Five wrong tries lock recovery for 15 minutes.

## Several devices

You can be signed in on up to 25 devices (sessions) at once, and up to 10 of
them can be connected live at the same time. Past either limit the oldest one
is dropped. You can see and sign out each one in
**Settings**, or sign out everywhere. Changing your password signs out every
other device.

## Deleted accounts

Deleting an account removes its messages, files and sign-ins for good, and
wipes the free space they used. Restoring an old backup does not bring it back:
the server deletes it again at start-up, as long as the owner restored the
whole data folder.

Some things stay:

- copies of its messages that other members forwarded, without the name
- backup files made before the deletion, until they are deleted (a restore of
  one deletes the account again)
- link preview cards for links it posted, until no message has used them for
  a while (30 days by default)
- server log lines written before the deletion, which can name the account
  and the addresses it used
- audit log entries about it, but without the name

## What OwnCord does not have

- **No federation.** Servers never talk to each other.
- **No listing you did not ask for.** Nobody finds your server unless you give
  them the address, or you switch Discovery on in the admin panel (it is off by
  default) and apply for the public server list.
  - While it is on, anyone who knows the address can read what you wrote for the
    list: a description, tags, languages and a region. They also see whether new
    people can join, and a hash of the code that proves an application is yours.
  - A listed server's address is public. The list is a file in a GitHub
    repository of its own; your server never contacts it.
  - The desktop and Android apps download that list from GitHub
    (`raw.githubusercontent.com`) only when someone opens Discover on the sign-in
    page. They contact a listed server only when that person picks it. Turn
    Discover off under **Settings > Advanced**.
- **No shared accounts.** The same username on two servers is two different
  people.
- **No telemetry, no phone-home.** A server on a network without internet
  works. The things it connects out for (update checks, the voice server
  download, the GIF picker, Let's Encrypt, push notifications) only happen when
  someone uses them. One is on by default: **link previews**. When a member
  posts a link, the server fetches that page from its own address to build the
  preview card, so the linked site sees the server's address. Turn it off with
  `link_previews.enabled: false`.
- **No encrypted text chat.** That would cost search, moderation and history.

## For contributors

Code comments that point to `docs/trust-model.md` for the desktop preview
destination policy (C-09), the outbound connections table or the at-rest and
transport tables mean the [evidence page](architecture/trust-model-evidence.md),
which keeps those sections with their code and test references.
