import { defineCatalog } from "./format";

/**
 * QR code sign-in copy. Only the lazily loaded sign-in code panel and the Add a
 * phone dialog read it, so it stays out of connect.ts and the startup chunk.
 */
export const deviceSignInText = defineCatalog("deviceSignIn", {
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.newCode": "Show a new code",
  "common.loading": "Getting a code…",
  "common.unsupported": "This server does not support signing in with a QR code yet.",
  "common.codeFailed": "Could not get a code. Try again.",
  "common.drawFailed": "The QR code could not be drawn.",
  "common.refused": "The sign-in was not approved.",
  "common.expired": "The code expired.",
  "common.numberExpired": "That took too long, or it was cancelled.",

  "pc.title": "Sign in with your phone",
  "pc.steps": "Open OwnCord on your phone, go to Settings › Account and tap Scan QR code.",
  "pc.qrLabel": "QR code to sign in with your phone",
  "pc.renews": "{server} · new code in {left}",
  "pc.covered":
    "The code is hidden while streamer mode is on. You can change that in Settings › Streamer mode.",
  "pc.usePassword": "Use a password instead",
  "pc.numberTitle": "Type this number on your phone",
  "pc.numberHint":
    "{username} is approving. Your phone asks for it before it signs this computer in.",

  "add.title": "Add a phone",
  "add.passwordHint": "The code signs a phone in to your account, so enter your password first.",
  "add.passwordLabel": "Password",
  "add.passwordRequired": "Password is required.",
  "add.continue": "Continue",
  "add.steps":
    "On your phone, open OwnCord and tap Scan QR code on the sign-in screen. It fills in the server and signs you in.",
  "add.qrLabel": "QR code to sign a phone in",
  "add.left": "Works once, for {left} more",
  "add.covered": "The code is hidden while OwnCord is in the background or streamer mode is on.",
  "add.localOnly":
    "This app is connected to {host}, which a phone cannot reach. Sign in here with the server's own address first.",
  "add.numberLabel": "Number your phone shows",
  "add.numberRequired": "Type the two digits your phone shows.",
  "add.device": "{device} at {ip} wants to sign in to your account.",
  "add.app": "OwnCord app",
  "add.notYou": "Your phone shows no number? Then cancel: someone else used this code.",
  "add.approve": "Sign in that phone",
  "add.approveFailed": "Could not sign the phone in. Try again.",
  "add.finishing": "Waiting for your phone…",
  "add.done": "Your phone is signed in.",

  "scan.title": "Scan QR code",
  "scan.hint":
    "Point the camera at the code on your computer. Only scan a code on a computer in front of you.",
  "scan.starting": "Starting the camera…",
  "scan.denied": "OwnCord may not use the camera. Allow it in your phone's settings and try again.",
  "scan.failed": "The camera could not be started.",
  "scan.other": "That is not an OwnCord sign-in code.",
  "scan.newer": "That code needs a newer version of this app. Update OwnCord first.",
  "scan.again": "Scan again",

  "phone.wrongCode":
    "That code signs a computer in. Sign in on this phone first, then scan it from Settings › Account.",
  "phone.title": "Sign in with your computer",
  "phone.contacting": "Contacting {server}…",
  "phone.confirmTitle": "Sign in as {username}?",
  "phone.confirmHint": "On {server}. Continue only if this is your account.",
  "phone.continue": "Continue",
  "phone.numberTitle": "Type this number on your computer",
  "phone.numberHint": "Your computer asks for it before it signs this phone in.",
  "phone.used": "The code expired or was already used. Show a new one on your computer.",
  "phone.otherCert":
    "This server shows another certificate than the one in the code, so the sign-in stopped. Someone may be listening in on this network. Try another network, or ask the server owner.",
  "phone.failed": "Could not reach the server. Try again.",

  "approve.title": "Sign in on a computer",
  "approve.wrongCode":
    "That code signs a phone in. Scan the code on the computer's sign-in screen instead.",
  "approve.checking": "Checking the code…",
  "approve.otherServer":
    "That computer is signing in to {host}, but this phone is signed in to {server}. Choose the same server on both.",
  "approve.used": "The code expired or was already used. Scan the new one on that computer.",
  "approve.failed": "Could not check the code. Try again.",
  "approve.account": "Signs in as {username} on {server}",
  "approve.address": "Address {ip}",
  "approve.numberLabel": "Type the number on that computer's screen",
  "approve.numberRequired": "Type the two digits that computer shows.",
  "approve.warning":
    "Did someone send you this code? Then cancel. They would get into your account.",
  "approve.warningFar":
    "That computer is on another network than this phone. Continue only if it is in front of you. If someone sent you this code, cancel: they would get into your account.",
  "approve.button": "Sign in that computer",
  "approve.approveFailed": "Could not sign that computer in. Try again.",
  "approve.finishing": "Waiting for that computer…",
  "approve.done": "That computer is signed in.",
});
