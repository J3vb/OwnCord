import { defineCatalog } from "./format";

/**
 * Connect, sign-in, trust and session copy: the connect page and its
 * server panel, login and two-factor forms, the incompatible-server notice,
 * the certificate trust prompts, the post-login overlay and the session
 * messages main.ts raises. It ships in the
 * startup chunk, so it also holds the few shell messages raised by startup
 * modules (the render fallback, the channel-deleted notice, the DM helpers the
 * dispatcher reaches) and keeps shell.ts, the main page's catalog, out of it.
 */
export const connectText = defineCatalog("connect", {
  "common.cancel": "Cancel",
  "link.openFailed": "Couldn't open the link",
  "common.close": "Close",
  "common.unknown": "Unknown",
  "common.settings": "Settings",
  "modal.save": "Save",

  "media.playPauseGif": "Play/pause GIF",

  "update.downloadingPercent": "Downloading update… {percent}%",
  "update.downloadingMb": "Downloading update… {mb} MB",
  "update.downloading": "Downloading update…",
  "update.unavailable":
    "This install cannot update itself. Ask your server administrator for the new version.",
  "update.unconfirmed":
    "The server offered no update for this install. If one exists, ask your server administrator.",
  "update.dismiss": "Dismiss",
  "update.available": "Update v{version} available",
  "update.ready": "OwnCord {version} is ready to install",
  "update.availableAndroid": "OwnCord {version} is available",
  "update.metered": "You're on mobile data: the update downloads over it.",
  "update.seeWhatsNew": "See what's new",
  "update.progressMb": "{received} of {total} MB",
  "update.now": "Update Now",
  "update.later": "Later",
  "update.drawerRow": "Update to {version}",
  "update.smartScreen":
    "Windows will show “Windows protected your PC” because this installer is not signed. Choose More info, then Run anyway to continue.",
  "update.installedRestarting": "Update installed. Restarting…",
  "update.installedRestart": "Update installed. Please restart OwnCord to finish.",
  "update.failed": "Update failed. Please try again later.",
  "update.installing": "Installing update… Enter your password to continue.",
  "update.cancelled": "Update cancelled.",
  "update.notAuthorized":
    "OwnCord could not get permission to install the update. Install the new .deb by hand.",
  "update.retry": "Retry",
  "update.androidConfirm":
    "Tap Install in the Android prompt to finish the update. Closed it? Tap Retry.",
  "update.androidPermission":
    "Allow OwnCord to install apps on the settings page that opened, then tap Retry.",
  "update.versionChanged": "A newer update was published. Checking for it now.",
  "update.locationReadonly":
    "OwnCord cannot replace its AppImage in this folder. Move it to a folder you own, such as ~/Applications, or download the new AppImage by hand.",
  "update.androidOpening": "Update downloaded. Opening the Android installer…",

  "voice.disconnected": "You were disconnected from voice",
  "voice.afkChannelFallback": "the AFK channel",
  "voice.movedAfk": "Moved to {channel} because you were idle",
  "voice.movedBy": "{name} moved you to {channel}",
  "voice.movedGeneric": "You were moved to {channel}",
  "voice.movedChannelFallback": "another voice channel",
  "voice.channelFull": "That voice channel is full",
  "voice.joinUnanswered": "Could not join voice: the server did not answer. Try again.",
  "voice.videoLimit": "That voice channel has reached its video limit",

  "brand.tagline": "Self-hosted chat — Your server, your rules",
  "profiles.defaultName": "Local Server",
  "profiles.saveFailed": "Could not save server profiles",
  "settings.notAuthenticated": "Not authenticated",

  "servers.heading": "Servers",
  "servers.showList": "Show saved servers",
  "servers.hideList": "Hide saved servers",
  "servers.addButton": "+ Add Server",
  "servers.autoLogin.disable": "Disable auto-login",
  "servers.autoLogin.enable": "Enable auto-login",
  "servers.autoLogin.enabled": "Auto-login enabled",
  "servers.remove": "Remove server",
  "servers.deleteConfirmTitle": "Remove saved server?",
  "servers.deleteConfirmBody":
    "Remove {name} from this app? Your account on the server is not touched. You can add it again, but the saved sign-in is deleted.",
  "servers.empty": "No saved servers yet — add one below.",
  // This number times one REST call through the desktop TLS tunnel (a fresh
  // connection and handshake per request, about 3× the network RTT), so it is
  // labelled "response time" rather than claimed to be a ping.
  "servers.latency": "{ms}ms response time",
  "servers.online": "{count} online",
  "servers.clientUpdateNeeded": "Client update needed",
  "servers.serverUpdateNeeded": "Server update needed",
  "servers.add.title": "Add Server",
  "servers.add.nameLabel": "Server Name",
  "servers.add.namePlaceholder": "My Server",
  "servers.add.hostLabel": "Host Address",
  "servers.add.submit": "Add Server",
  "servers.add.browse": "Browse servers",
  "servers.add.invalidHost": "Invalid server address (expected host or host:port)",
  "servers.add.duplicateHost": "This server is already in your list.",

  "incompatible.clientOlder":
    "{host} runs a newer version of OwnCord than this app. Update this app to connect.",
  "incompatible.serverOlder":
    "{host} runs an older version of OwnCord than this app. Ask the server owner to update it.",
  "incompatible.unknown": "{host} runs a different version of OwnCord, so this app can't connect.",
  "incompatible.updateClient": "Update client",
  "incompatible.leave": "Choose another server",

  "login.subtitle": "Connect to your server",
  "login.title": "Sign in",
  "login.registerTitle": "Register",
  "login.hostLabel": "Server Address",
  "login.hostPlaceholder": "e.g. chat.example.com:8443",
  "login.usernameLabel": "Username",
  "login.passwordLabel": "Password",
  "login.rememberPassword": "Remember password",
  "login.autoConnect": "Auto connect",
  "login.staySignedIn": "Stay signed in",
  "login.staySignedInHint": "On by default on your phone. Untick on a shared device.",
  "login.inviteLabel": "Invite Code",
  "login.toRegister": "Need an account? Register",
  "login.toLogin": "Already have an account? Sign in",
  "login.recoverLink": "Lost your password or 2FA device? Recover your account",
  "login.togglePassword": "Toggle password visibility",
  "login.connecting": "Connecting…",
  "login.loggingIn": "Signing in…",
  "login.registering": "Registering…",
  "login.serverBusyRetrying": "Server busy, retrying…",
  "login.registrationClosed": "Registration closed",
  "login.autoConnecting": "Auto-connecting...",
  "login.waitingForServer": "Waiting for {server}…",
  "login.qrButton": "Sign in with a QR code",
  "login.qrScan": "Scan QR code",
  "login.qrUnavailable": "Could not open the QR code sign-in. Try again.",
  "login.recoveryUnavailable": "Account recovery is unavailable.",
  "registration.closedNotice": "Registration is closed on this server.",
  "registration.approvalNotice":
    "Registration requires admin approval. You can register now, but an admin must approve your account before you can sign in.",
  "registration.pendingApproval":
    "Registration received. An admin has to approve your account before you can sign in.",

  "validation.hostRequired": "Server address is required.",
  "validation.hostInvalid":
    "That is not a server address. Use a name or IP address with an optional port, like chat.example.com:8443.",
  "validation.usernameRequired": "Username is required.",
  "limits.usernameHint":
    "{min}–{max} characters: letters, digits, _ . and -. Start with a letter or digit.",
  "limits.lineHint": "Up to {max} characters, on one line.",
  "limits.checkField": "Check the highlighted field.",
  "limits.reached": "Limit of {max} characters reached.",
  "limits.usernameTooShort": "Username must be {min}–{max} characters.",
  "limits.usernameTooLong": "Username must be {min}–{max} characters.",
  "limits.usernameReserved": "Username is reserved.",
  "limits.usernameInvisible": "Username must not contain invisible characters.",
  "limits.usernameStart": "Username must start with a letter or digit.",
  "limits.usernameChars": "Username may only contain letters, digits, '_', '.' and '-'.",
  "limits.usernameMarkPlacement": "Username has a combining mark that does not follow a letter.",
  "limits.usernameMarkStack": "Username must not stack more than {max} combining marks.",
  "limits.displayNameTooLong": "Display name must be at most {max} characters.",
  "limits.statusTooLong": "Custom status must be at most {max} characters.",
  "limits.groupNameTooLong": "Group name must be at most {max} characters.",
  "validation.passwordRequired": "Password is required.",
  "validation.passwordTooShort": "Password must be at least {min} characters.",
  "validation.placeholderPassword":
    "That is the saved-password placeholder, not a password. Choose a different one.",
  "validation.inviteRequired": "Invite code is required for registration.",

  "totp.title": "Two-Factor Authentication",
  "totp.description":
    "Enter the 6-digit code from your authenticator app, or an emergency recovery code.",
  "totp.placeholder": "000000 or XXXXX-XXXXX",
  "totp.inputLabel": "Authentication or recovery code",
  "totp.verify": "Verify",
  "totp.verifying": "Verifying…",
  "totp.invalidCode": "Enter a 6-digit code or an 11-character recovery code.",
  "totp.failed": "Verification failed.",
  "totp.recoveryLast": "That was your last recovery code. Make new ones in Settings > Account.",
  "totp.recoveryLeft": "Recovery codes left: {count}. Make new ones in Settings > Account.",

  "cert.mismatch.title": "Certificate Warning",
  "cert.mismatch.heading": "Certificate Changed",
  "cert.mismatch.description":
    "This server is presenting a different certificate from the one you trusted before. Routine renewals from public certificate authorities no longer prompt, so seeing this on a server you use regularly deserves extra care: verify the fingerprint with the owner before accepting. Ask the server owner for the current fingerprint through another channel, such as a call or a chat outside OwnCord (the owner finds it on the admin Dashboard), and accept only if it matches Current below, character for character. If it does not match, or you cannot check, choose Disconnect.",
  "cert.mismatch.previous": "Previous",
  "cert.mismatch.current": "Current",
  "cert.mismatch.reject": "Disconnect",
  "cert.mismatch.accept": "Accept New Certificate",
  "cert.notTheScannedOne":
    "This server's certificate is not the one in the code you scanned, so nothing was sent. Check the network and scan again.",
  "cert.firstUse.title": "New Server Certificate",
  "cert.firstUse.heading": "Confirm the certificate fingerprint",
  "cert.firstUse.description":
    "This is the first connection to this server, so its certificate is not yet trusted. Verify the fingerprint below out-of-band (e.g. with the server operator) before trusting it — on an untrusted network an attacker could present a fake certificate.",
  "cert.firstUse.fingerprint": "Fingerprint",
  "cert.firstUse.accept": "Trust This Certificate",
  "cert.notAccepted": "The certificate was not accepted, so the server stays disconnected.",
  "cert.host": "Host",

  "connected.title": "Connected!",
  "connected.loggedInAs": "Logged in as {username}",
  "connected.loading": "Loading server data...",
  "connected.ready": "Ready!",

  "session.expired": "Your session expired — sign in again.",
  "session.signedOut": "You were signed out of this device. Sign in again.",
  "session.banned": "You have been banned.",
  "error.serverFallback": "Server error",
  "error.tlsFailed":
    "The server's certificate couldn't be verified. Check the server address, or ask the server owner.",
  "error.rateLimited": "Too many requests. Try again later.",
  "error.accountLocked":
    "Your account is temporarily locked after too many failed sign-in attempts. Try again later.",
  "error.totpTooManyAttempts": "Too many incorrect codes. Try again later.",
  "error.registrationQueueFull":
    "This server is not accepting new applications right now. Try again later.",
  "error.loginUnavailable": "Sign-in is temporarily unavailable. Try again shortly.",
  "error.registrationFailed": "Registration failed. Please try again.",
  "error.recoveryLocked":
    "Account recovery is temporarily locked after too many failed attempts. Try again later.",
  "error.tooManyAttempts": "Too many failed attempts. Try again later.",
  "error.registrationRateLimited":
    "Too many accounts have been created from this network. Try again later.",
  "error.authBusy": "The server is busy right now. Try again in a moment.",
  "error.couldNotComplete": "The server could not complete that right now. Try again shortly.",
  "error.recoveryCredentialBudget":
    "Too many recovery credentials have been issued. Try again later.",
  "error.registrationUnavailable": "Registration is temporarily unavailable. Try again shortly.",
  "error.sessionFailed": "Could not start your session. Try signing in again.",
  "error.registeredSignInFailed":
    "Your account was created, but signing in failed. Sign in to continue.",
  "error.totpUnavailable": "Two-factor verification is temporarily unavailable. Try again shortly.",
  "error.logoutFailed": "Could not sign out. Try again.",
  "error.deleteAccountFailed": "Could not delete your account. Try again.",
  "error.totpEnableFailed": "Could not turn on two-factor authentication. Try again.",
  "error.totpDisableFailed": "Could not turn off two-factor authentication. Try again.",
  "error.recoveryCodesFailed": "Could not create new recovery codes. Try again.",
  "error.recoveryFailed": "Account recovery failed. Please try again.",
  "error.recoveryKitFailed": "Could not create a recovery kit. Try again.",
  "error.recoveryCredentialFailed": "Could not issue a recovery credential. Try again.",
  "error.unauthorized": "Your session has expired — sign in again.",
  "error.savedSignInUnreadable":
    "Your saved sign-in could not be read on this device. Sign in again.",
  "error.invalidCredentials": "Incorrect username or password.",
  "error.forbidden": "You don't have permission to do that.",
  "error.newMemberWait": "New members wait a few minutes before they can do this.",
  "error.mentionLimit": "Too many mentions, wait a moment.",
  "error.registrationPaused": "This server isn't taking new members right now. Try again later.",
  "error.notFound": "That item no longer exists.",
  "error.banned": "Your account has been suspended.",
  "error.bannedAppeal": "To appeal, contact the server owner: {contact}",
  "error.unavailable": "The server is temporarily unavailable. Try again.",
  "error.storageQuota": "Your storage is full — delete files or ask a server admin.",
  "error.transferTimedOut":
    "The upload took too long for this connection. Try a smaller file or a faster network.",
  "error.storageLowDisk": "The server is low on disk space — try again later.",
  "error.storageError": "The server could not store that. Try again.",
  "error.gifDisabled": "GIF search is not configured on this server.",
  "error.lastRole": "A member must keep at least one role.",
  "error.pushDisabled": "Notifications are not enabled on this server.",
  "error.loginSessionRequired": "Sign in with your password to change this.",
  "session.passwordRemoveFailed": "Could not remove the saved password — it is still stored",
  "session.signInRemoveFailed":
    "Could not remove the saved sign-in — it is still stored. OwnCord tries again when you are back on this page.",
  "session.credentialsSaveFailed": "Could not save credentials — auto-login won't work",
  "session.savedLoginUnavailable":
    "Saved-password login is unavailable here — please type your password.",
  "session.autoLoginFailed": "Auto-login failed",
  "session.autoLoginFailedDetail": "Auto-login failed: {message}",
  "session.connectTimeout":
    "Couldn't reach this server — it may be offline. Check your connection and try again.",
  "session.readyTimeout":
    "The server accepted your sign-in but did not finish loading. Try again in a moment.",
  "session.unreadableReply":
    "The server sent a reply this version of OwnCord cannot read. Update OwnCord or ask the server owner to update the server.",
  "session.codeLoadFailed":
    "Part of OwnCord failed to load. Check your connection, or reload, and try again.",
  "session.unreadableWriteReply":
    "The server's reply could not be read, but your change may have been saved. Check before trying again.",
  "error.gatewayBlocked":
    "Your server's security filter is blocking the app. It wants a check the app can't show, like a captcha. This usually clears on its own. If it keeps happening, the server owner can allow OwnCord in the filter (see the hosting guide).",
  "error.notJson":
    "The server answered with a web page instead of the API. A proxy or network gateway in front of it may be intercepting requests.",
  "session.loginFailedStatus": "Login failed ({status})",
  "session.loginUnreadable": "Login failed: the server returned an unreadable response.",

  "app.renderFailed": "Something went wrong rendering this section.",
  "app.reload": "Reload",
  "app.signOut": "Sign out",
  "app.channelDeleted": "You no longer have access to this channel, or it was deleted",
  "app.dmNoMessages": "No messages yet",
  "app.dmCreateFailed": "Failed to create DM",
  "dm.closedActive": "This conversation was closed",
  "dm.removedFromGroup": "You're no longer in this group conversation",
  "app.dmCreateGroupFailed": "Failed to create group DM",
  "app.dmGroupRefused":
    "One of these people can't be added right now. A pending message request can cause this.",
  "app.reactionLimit": "This message has reached the reaction limit (20)",
  "app.sendBeforeRestore":
    "The server was restored — check the conversation before sending this again.",
  "app.loadHistoryFailed": "Failed to load message history",

  "dm.emptyGroup": "Empty group",
  "dm.unknownUser": "Unknown user",
  "dm.more": "and {count} more",
  "channel.voiceCategory": "Voice",
  "channel.pinnedGroup": "Pinned",
  "channel.pinNotConnected": "Not connected",
  "notifications.channelFallback": "Channel {id}",
  "notifications.mentioned": "{author} mentioned you in {channel}",
  "notifications.mentionedIn": "You were mentioned in {channel}",
  "notifications.inChannel": "{author} in {channel}",
  "notifications.inThread": "{channel} › {thread}",
  "notifications.newIn": "New message in {channel}",
  "notifications.spoiler": "Spoiler",
  "notifications.streamerTitle": "OwnCord",
  "notifications.streamerBody": "New message",
  "streamer.toast.on": "Streamer mode on",
  "streamer.toast.off": "Streamer mode off",
  "streamer.toast.stillOn": "Streamer mode stays on while you share your screen or OBS is running",
  "notifications.androidChannel.messages": "Messages",
  "notifications.androidChannel.messagesDesc": "Direct messages, mentions and channel messages",
  "notifications.push.title": "New messages on {server}",
  "notifications.push.body": "Open OwnCord to read them",
  "notifications.attachment": {
    one: "sent an attachment",
    other: "sent {count} attachments",
  },
  "retention.kept": "keeps messages until they are deleted",
  "retention.deleted": {
    one: "deletes messages after {days} day",
    other: "deletes messages after {days} days",
  },
  "retention.notice":
    "By default this server {window}; attachments are removed with their messages.",

  "blocks.blockedByMe": "You've blocked this user. Unblock to send messages.",
  "blocks.blockedByThem": "You can't message this user right now.",
});
