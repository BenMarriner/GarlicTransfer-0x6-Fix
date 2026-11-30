EBT Layout Theme

Copy this ebt folder into the Skins folder beside GarlicTransfer.exe.
Choose EBT in the sidebar Skin selector. Use Reload after editing the files.
This theme needs the updated GarlicTransfer build with version 2 layouts
and console page templates.

The black-and-gold dashboard follows the supplied EBT screenshot.
The logo is the original EBT artwork supplied with the UI example.
The theme uses GarlicTransfer's current console discovery, pairing, navigation,
file trees, editor, accounts and transfers. Quick Actions open the same app
screens. The radar is decorative. Console status and activity are live.

EDITING
skin.json sets the name, palette, base layout and artwork.
layout.html places the app components using data-ui-slot placeholders.
console.html places the existing console discovery and pairing controls.
theme.css controls the shell, typography and spacing.
logo.svg supplies the EBT logo.
assets contains the theme icons and bundled Rajdhani fonts.
Rajdhani by Indian Type Foundry is included under the SIL Open Font License.
The original license is assets/OFL-Rajdhani.txt.
Font source: https://github.com/google/fonts/tree/main/ofl/rajdhani

Keep all nine slots exactly once. Their names are brand, navigation, users,
skins, footer, status, connection, pages and log. Keep the placeholders empty.
The app fills them with its current controls. The optional console page also
keeps console-discovery and console-pairing once each.

Colour-and-mascot version 1 skins can keep their existing skin.json format.

SELECTOR GROUP
This layout skin appears under the --MOD-- heading in the Skin selector.
The app identifies layout/CSS/page mods automatically. Keep the folder in
Skins as before; no manifest category or folder change is needed.
Normal colour-and-mascot skins remain outside that group.
