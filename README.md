# Church AVL

One simple page for lights, microphones, music and screens. It runs on one computer at church; everyone else opens it in a browser on a phone, tablet or laptop on the same network.

## Do I need API keys?

No. None of the three systems uses them. Each has network control that you turn on:

| System | How the app talks to it | What to turn on |
|---|---|---|
| ProPresenter 7.9 or newer | HTTP API | Settings > Network > Enable Network. Note the IP address and port. |
| Lightkey 3.7 or newer | OSC over UDP, port 21600 | Settings > External Control > Enable OSC |
| Behringer X32 | OSC over UDP, port 10023 | Nothing. Give it a fixed IP on the church network (Setup > Network). |

## Set up (once)

1. Pick a computer that stays on during services, on the same network as the gear. The ProPresenter or Lightkey Mac is fine.
2. **Mac:** nothing to install. The first start downloads what it needs (about 50 MB), so the Mac needs internet that one time. **Windows:** install Node.js (LTS) from https://nodejs.org first.
3. Double-click **Start AVL (Mac).command** or **Start AVL (Windows).bat**. If the computer asks about network access, allow it.
   - On a Mac, if it is blocked as an unidentified developer, open System Settings > Privacy & Security, scroll down and choose Open Anyway.
4. The window shows the web address for phones and tablets, a **Full controls PIN** and a **Settings PIN**.
5. Open the address, tap **More controls**, enter the Settings PIN, then tap **Settings**. Enter the three IP addresses and save.
6. Open Settings again to choose channels. The X32's own channel names appear in the lists.
7. For each light, control-click the cue in Lightkey, choose **External Control > Copy OSC Address**, and paste it in. A slider needs a cue whose control type is a **fader**.

### Put it in the Dock (Mac)

The church-avl folder holds two apps, **Church AVL** and **Church Broadcast**. Drag them from the folder to the Dock, but leave the originals in the folder. Clicking one starts it if needed, then opens its page.

The app itself still runs in a Terminal window, which stays hidden. Quitting Terminal stops it. The PINs and the address for tablets are shown in that window: click Terminal in the Dock to see them.

On a phone, use the browser's "Add to Home Screen" so it opens like an app.

## Who can do what

| | Gets | Needs |
|---|---|---|
| Simple page | Anything ticked "Simple page" in Settings, plus media and Next/Back/Clear | Nothing (or a PIN, if you turn that on) |
| Full controls | Everything: speakers, colors, exact levels, songs and slides | Full controls PIN |
| Settings and Lock | Changing the setup, locking and unlocking | Settings PIN |

On a shared tablet, tap **Simple view** when you finish so the next person can't use the full controls.

## Locking everyone out

Tap **Lock** and enter the Settings PIN. Every phone and tablet shows "Controls are locked" straight away, including the one you used. It stays locked if the app restarts.

- **Use on this device only** lets you keep working while everyone else stays locked out.
- **Unlock for everyone** ends it.

The lock covers this app only. It can't stop someone touching the X32 itself, using an X32 mixing app, or using the ProPresenter or Lightkey computers.

## Light colors

In Settings, make a color group and list its fixtures as Lightkey names them. A color stays until you tap **Normal**, which hands the lights back to Lightkey. The lights must already be on to show a color, and only color-changing fixtures respond.

## Spotify

Needs the Spotify app on a Mac. Turn it on in Settings, then answer **Allow** when that Mac asks whether Terminal may control Spotify. If you missed that, use System Settings > Privacy & Security > Automation. Add playlist buttons by pasting links from Spotify's Share > Copy link to playlist. Volume is controlled by the music channel on the X32.

**If Spotify is on a different Mac:**

1. On that Mac, download this repository (green **Code** button > **Download ZIP**), unzip it and move the folder to the Desktop.
2. Double-click **Start Spotify Helper (Mac).command**. Its window shows an IP address and a helper code. Allow the network and Spotify questions.
3. In the AVL app, open Settings > Spotify, choose **Another Mac** and enter both.

Keep the helper window open while you use it, and don't let that Mac sleep or change its IP address. The music has to reach the X32 from that Mac for the music slider to control its volume.

Spotify's terms cover personal use, not playing music publicly. Check what your church is licensed for before using it with a congregation.

## Broadcast (livestream control)

A second app for the livestream: ATEM switching, PTZ cameras, the online mix, slides, and a view of what is going out. It runs beside this one, at the same address but ending in **:8090**.

**Start it:** double-click **Start Broadcast (Mac).command**. The first start downloads about 65 MB of video parts. It uses the same PINs: Full controls PIN to use it, Settings PIN to set it up.

**Set it up** under Settings:

1. **ATEM:** its IP address. The ATEM must be plugged into the network, not only USB.
2. **Livestream picture:** the ProPresenter screen that feeds your encoder. Pick a capture device or a screen connected to the Mac that runs Broadcast, or a network video address. The Mac asks for permission the first time: allow Terminal under System Settings > Privacy & Security > Camera, or Screen & System Audio Recording.
3. **Cameras:** each camera's IP address, which ATEM input it is on, and its video address. If a camera doesn't respond, try the other connection types.
4. **Online mix:** the X32 bus and the channels to show.

**Good to know**

- **The online mix only touches the bus you choose.** If that bus's sends are post-fader on the X32, the room engineer's faders still change the online mix. Set them to pre-fader to keep the two apart.
- **Follow a person** steers left, right, up and down. It doesn't zoom. Zoom to a waist-up or wider shot first, and leave some room around the person. Tap someone in the picture to follow them instead. It can't recognize faces, so it may pick the wrong person when people cross.
- Moving a camera by hand always stops following and automatic moves. A camera also stops if the tablet or its video drops out.
- **Cycle shots when off air** never moves a camera that is on air.
- Pictures on tablets run a little behind. Don't use them to judge lip sync.
- The AVL app's **Lock** doesn't lock Broadcast. Broadcast always needs a PIN.

`npm run demo:broadcast` runs it with pretend equipment (PINs 5678 and 1234).

## Updating

The app updates itself. Each time you start it, it checks this GitHub repository and installs anything newer before opening. It never updates while running, so to get a new version, close the window and start it again.

If there's no internet, or the new version doesn't pass a quick check, it starts the version you have. Settings and PINs are kept in a hidden folder named `.church-avl` in your home folder, so updates don't touch them.

## Before the first service

Test with nobody in the room:

- Move each mic and music slider and watch the X32 fader follow. Move the X32 fader and watch the app follow.
- Move the house light slider. If nothing happens, open Lightkey's External Control Log to see what arrived.
- Show a media item and a slide, then press Clear.

## Good to know

- **Sliders only move when dragged.** Tapping the track does nothing, so a stray touch can't blast a mic.
- **Loudest allowed** in Settings limits how far volunteers can raise each channel.
- **Light levels are "last sent from this app".** Lightkey doesn't report its levels, so changes made in Lightkey don't appear here.
- **The app can't always tell that Lightkey is closed**, for the same reason.
- **Clear** removes slides, media, messages and props, but leaves ProPresenter audio playing.
- The X32 sends live updates to at most four apps at once. If many tablets run X32 apps, this one may update more slowly.
- Anyone on the same network can open the page. Keep it off guest Wi-Fi, or turn on the simple page PIN in Settings. Don't expose it to the internet.

## Practice mode

`npm run demo` runs the app with pretend equipment. Its Settings PIN is 1234 and its Full controls PIN is 5678.

## If something goes wrong

- **Forgot a PIN:** the Full controls and Settings PINs are shown in the window each time the app starts.
- **Start over:** stop the app and delete the `.church-avl` folder in your home folder.
- **Port already in use:** the app is probably already running. To use another port, start it with `PORT=8085 node server.js`.

`npm test` runs the automated tests against simulated equipment.
