# Spatial Office

Spatial Office is a SwiftUI companion to this fork's T3 web client. The visionOS app places active lanes in a mixed immersive space. The macOS app uses the same setup panel and lets you prepare avatar profiles at your desk.

## Build and connect

1. Build the web client bundled with the app. From the repository root, run this with the repository's Node version.

   ```sh
   VITE_HOSTED_APP_CHANNEL=latest T3CODE_WEB_SOURCEMAP=0 \
     vp run --filter @t3tools/web build -- --outDir ../spatial/WebClient
   ```

2. Open `SpatialOffice.xcodeproj` in Xcode 27. Select the **SpatialOffice** scheme and choose **My Mac** or **Apple Vision Pro**. For a physical headset, set your Apple development team under Signing & Capabilities. The headset requires visionOS 27 for microphone capture.
3. In the T3 environment you already use, make a fresh one-time link in **Settings → Sharing & access**. In Spatial Office, open **Settings** and choose **Connection**. Paste the link in **Add environment**, or enter the environment's reachable server address and its pairing code. Choose **Pair**, review the destination, and finish pairing.
4. On Vision Pro, open a conversation and choose **Place in Room** in the toolbar. Its avatar appears nearby at the lane’s saved scale. Use **Room Options** to change the scale, place it on a surface, or remove it.

Spatial Office bundles its own T3 interface and uses your existing environment for conversations and previews. Use a network address reachable from the headset. Each lane keeps its existing provider, model, worktree, and T3 permissions. **Open conversation** and **Open preview** show the lane in the office window.

## Talk and configure

Face a placed avatar and speak when **Look to Talk** is enabled. Vision Pro asks for microphone permission the first time. Use **Room Options** to turn Look to Talk on or off. Looking away for one second finishes dictation and sends the transcript to the lane where you began. **Read replies aloud** controls speech playback for replies to those turns.

On macOS, open Spatial Office **Settings** from the app menu or press **Command–Comma**. On Vision Pro, choose **Settings** at the top right of the main Spatial Office window.

Choose **Bot Robot** in **Avatars** if its model files were included in your build. To use a different Bot model, choose **Custom model** and import a USDZ or enter an HTTPS model URL. When the sibling files are readable, importing a Bot model such as `ChonkyRobot_Idle.usdz` also imports the matching **Idle**, **Wave**, **Walking**, and **Running** clips. You can import or replace each clip individually. Use clips exported from the same rig as the base model.

Spatial Office chooses clips from T3 lane activity. Idle lanes play **Idle**, queued lanes play **Walking**, working lanes play **Running**, and lanes that need input play **Wave**. Spoken replies also play **Wave**. If a clip is missing, its avatar falls back to **Idle**.

In **Settings → Profiles → Automatic sync**, choose the same iCloud Drive folder once on each device. Spatial Office syncs lane assignments, scales, imported USDZ models, and animation clips while the app is open. Lane assignments follow the same T3 environment and thread IDs on both devices. Place avatars from the headset. **Profiles → Model downloads** lists models available on the device and shows how many files have arrived for each pending avatar. The main window’s **Assign Avatar** menu lets you reuse a downloaded model on another lane.

### Use an avatar library on the Mac

Spatial Office reads existing custom models and clip assignments from Bot’s saved avatar library. Select a lane in **Settings → Avatars**, then use **Choose From Avatar Library**. You can also choose a top-level **Avatar Folder** that contains USDZ files or one folder per avatar. Spatial Office reads those folders and picks up the standard clips. On Vision Pro, choose that same top-level folder under **Settings → Avatars → Choose Avatar Folder** if it lives in iCloud Drive. If you already use it as your profile sync folder, Spatial Office checks it automatically. Models in the folder appear in **Assign Avatar** and are copied into the app with their clips when you pick them.

To let a lane use a model it creates, select it on the Mac and choose **Copy Avatar Instructions**. Paste the instructions into that lane. The agent can use an available 3D tool, such as Bot’s `Tools/make_avatar.py` with a configured ComfyUI server, and place the finished USDZ in the lane’s folder. Spatial Office applies the model and syncs it while the Mac app is open. For updates, move the completed model into place as `Avatar.usdz` after copying any standard animation clips.

Use **Export profile** and **Import profile** to move a profile by hand if needed.

### Include the Bot Robot preset

After building the web client and before building the Xcode app, put the four `ChonkyRobot_*.usdz` files from Bot's `Shared/Robot` folder in `apps/spatial/WebClient/BotAvatar/`. The build packages them locally. If the web client is rebuilt, copy the files into that directory again before rebuilding the Xcode app.
