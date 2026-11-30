Layout Theme Template

Copy this layout-theme-template folder into the Skins folder beside
GarlicTransfer.exe. Select Top Navigation Template in the sidebar Skin selector.
Use Reload after changing the files.

This example puts navigation along the top and moves user and skin controls
into a left tools column. It needs version 2 layout-theme support.

FILES
skin.json describes the theme. baseLayout can be classic or tree.
layout.html defines the shell using the app component slots.
theme.css controls positioning, sizes, spacing, fonts and appearance.
brand.name changes the displayed app brand. brand.logo can name an image.
mascot can name a PNG when a custom mascot is wanted.

SLOTS
Keep each slot exactly once, with an empty placeholder element.
brand holds the app branding.
navigation holds page buttons.
users holds the source-user selector.
skins holds the skin selector and Open / Reload buttons.
footer holds console connection status and app version.
status holds progress, Cancel and the power button.
connection holds the tree layout's console connection controls.
pages holds the current screens and their controls.
log holds the activity log.

The app owns the controls and their events. Add wrappers around slots and
reorder those wrappers to design a layout. Use theme-specific CSS classes.
Keep image and font paths relative to this folder. Add only files used by
the theme. The theme package contains HTML, CSS and artwork.

A themed button can use data-ui-action with one of these app actions:
open-console, open-download, open-upload, open-library, open-settings, open-crypto,
view-log, decrypt-save, encrypt-save, encrypt-current-save.
Use data-ui-drop="true" for optional folder / ZIP drops on decrypt-save or
encrypt-save buttons. Standard navigation is already in its own slot.
Theme JavaScript is not needed.

Version 1 colour-and-mascot skins can keep their current format. Version 2
layout and stylesheet fields are optional. Updates to existing app components
appear in the same slots. New shell slots may require a template update.

OPTIONAL CONSOLE PAGE
Set pages.console to an HTML file, as shown in the EBT example skin.json.
Keep empty console-discovery and console-pairing slots exactly once each.
The optional console-heading slot reuses the normal page heading.
All existing discovery, pairing and network controls stay owned by the app.

SELECTOR GROUP
This layout skin appears under the --MOD-- heading in the Skin selector.
The app identifies layout/CSS/page mods automatically. Keep the folder in
Skins as before; no manifest category or folder change is needed.
Normal colour-and-mascot skins remain outside that group.
