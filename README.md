# AMP Costing Filler

Chrome extension that fills the MIS costing of an Offset Sales Quotation from the costing Google Sheet. For staff with access to both.

## Install (once per PC, Windows 10 or 11)
1. Press **Code > Download ZIP** above, and extract it to a permanent place such as Documents. Do not delete that folder later.
2. In Chrome open `chrome://extensions` and turn on **Developer mode**.
3. Press **Load unpacked** and choose the `extension` folder inside it. Pin "AMP Costing Filler".
4. Click its icon, open **Settings**, paste the link of the costing Google Sheet and press **Save**.

Chrome must be logged in to the quotation site, and to a Google account that can open the sheet.

## Update
1. Double-click **update.bat** in the folder. It downloads the latest version; no Git or login is needed.
2. In `chrome://extensions` press the reload arrow on "AMP Costing Filler", then reload the quotation page.

If your folder came without update.bat, open [update.bat](update.bat), press **Download raw file**, and put it in the folder that has `manifest.json`.

## Use
1. Type the quotation number and press **Open form**.
2. Check the list. Yellow rows need your input.
3. Press **Fill everything**. It fills the product popups, Other Process and the costing. If the total matches the sheet it saves the form and copies each Unit Price to Unit Price (MIS).
4. Wait for "All saved", then check the form.

If the total does not match, the form is not saved and the panel shows what differs. If something is wrong, type what went wrong at the bottom of the panel and press **Report a problem**.

## Reports
When the costing sheet holds the MIS team's report link, a small report of every run (the values read and filled, and the messages) is sent to the MIS team by itself, so that errors can be found. Without that link nothing is sent. **Save debug report** gives the same report as a file. Reports hold customer prices, so never post one here.
