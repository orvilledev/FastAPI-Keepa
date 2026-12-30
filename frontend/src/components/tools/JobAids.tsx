import { Link } from 'react-router-dom'
import type { ReactNode } from 'react'
import { APP_NAME } from '../../constants/app'

const FAQ_ITEMS: { q: string; a: ReactNode }[] = [
  {
    q: `What is ${APP_NAME}?`,
    a: (
      <>
        {APP_NAME} is MetroShoe Warehouse&apos;s workspace for Keepa-based pricing compliance and day-to-day
        operational tools. The sidebar is organized into <strong>Menu</strong> (monitoring, project tracking, and shared data),{' '}
        <strong>Tools</strong> (document, shipment, and label utilities), and <strong>General</strong> (about, FAQ, and
        feedback). Warehouse station accounts open <strong>Label Station</strong>,{' '}
        <strong>Grade &amp; Resell SKUs</strong>, <strong>Pack List and Manifest Generator</strong>, and{' '}
        <strong>Freight Class</strong>, plus General pages. See the{' '}
        <Link to="/about" className="text-[#404040] font-medium underline">
          About
        </Link>{' '}
        page for a full feature overview.
      </>
    ),
  },
  {
    q: 'What is in the Menu section?',
    a: (
      <>
        Menu includes <strong>Dashboard</strong>, <strong>Notifications</strong>,{' '}
        <strong>Express Jobs</strong>, <strong>Daily Runs</strong>, <strong>Manage UPCs</strong>,{' '}
        <strong>Manage MAP</strong>, <strong>Seller List</strong>, <strong>Email List</strong>,{' '}
        <strong>Ship To Addresses</strong>, and <strong>Analytics</strong>. Express Jobs
        through Analytics require Keepa access; Dashboard and Notifications are available to all signed-in users.
        Warehouse-only accounts do not see the notifications bell.
      </>
    ),
  },
  {
    q: 'What does the Dashboard show?',
    a: (
      <>
        The Dashboard groups vendor daily runs into <strong>Active Runs</strong> (vendors with an upcoming scheduled
        countdown) and <strong>Inactive Runs</strong> (quick links to each vendor&apos;s daily-run page). It is the
        fastest way to see what is running now and what is idle.
      </>
    ),
  },
  {
    q: 'What are Express Jobs?',
    a: (
      <>
        Express Jobs are on-demand Keepa checks. You create a job, choose recipients, pick{' '}
        <strong>Use Manage UPCs</strong> for the selected vendor or paste a custom list, and run in{' '}
        <strong>API Mode</strong> (live Keepa data) or <strong>Import Mode</strong> (uploaded Keepa report file). Job
        status, results, and cleanup live under Express Jobs in the sidebar. Use{' '}
        <strong>Clear all completed runs</strong> to delete every completed Express and Daily Run at once
        (Off-Price Analytics archives stay). Completed runs are also removed automatically after 7 days.
        You can also delete a single job from the list or detail page.
      </>
    ),
  },
  {
    q: 'What are Daily Runs?',
    a: (
      <>
        Daily Runs are scheduled monitoring per vendor category (DNK, CLK, OBZ, REF, BOR, SFF, TEV, CHA, JFS). Open{' '}
        <strong>Daily Runs</strong> in the sidebar to pick a vendor hub, then configure schedule, mode, recipients, and
        reporting for that vendor.
      </>
    ),
  },
  {
    q: 'What is the difference between API Mode and Import Mode?',
    a: (
      <>
        <strong>API Mode</strong> pulls live Keepa data at run time. <strong>Import Mode</strong> compares the latest
        uploaded Keepa report file against MAP using Manage UPCs as run scope. Both modes use the same schedule time; the
        selected mode determines which data source is used.
      </>
    ),
  },
  {
    q: 'Can I switch modes and keep the same scheduled time?',
    a: (
      <>
        Yes. Use the mode toggle on a vendor Daily Run page (<strong>API Mode</strong> / <strong>Import Mode</strong>).
        The next scheduled run uses whichever mode is currently selected for that vendor.
      </>
    ),
  },
  {
    q: 'What is Manage UPCs?',
    a: (
      <>
        Manage UPCs opens a vendor hub (DNK, CLK, OBZ, and the other categories). From there you add, search, bulk-import,
        and delete UPCs for that vendor. Those lists define which products are included in scheduled and on-demand Keepa
        processing.
      </>
    ),
  },
  {
    q: 'What is Manage MAP?',
    a: (
      <>
        Manage MAP stores minimum advertised price (MAP) values by UPC and vendor. Daily Runs and Express Jobs compare
        Keepa pricing against these MAP entries to flag off-price listings.
      </>
    ),
  },
  {
    q: 'What is Seller List?',
    a: (
      <>
        Seller List maintains Amazon seller IDs and display names (for example{' '}
        <code className="rounded bg-gray-100 px-1.5 py-0.5 text-xs">A1HQOHOLTUK58E, Buy DBDeals</code>). Report output
        uses this directory to label sellers consistently.
      </>
    ),
  },
  {
    q: 'What is Email List?',
    a: (
      <>
        Email List is the shared directory of named email recipients used when configuring Express Jobs and Daily Runs.
        Add contacts individually or upload a list so report emails go to the right people.
      </>
    ),
  },
  {
    q: 'What is Ship To Addresses?',
    a: (
      <>
        Ship To Addresses is the catalog of Amazon FC ship-to codes and addresses. Download the template, then upload a
        matching workbook to add new codes or replace existing ones. Replacements are confirmed before they overwrite.
        Requires Keepa access.
      </>
    ),
  },
  {
    q: 'What is Analytics?',
    a: (
      <>
        Analytics shows off-price hit trends by vendor, seller, and period, with Excel download and email report.{' '}
        <strong>Hit Alert</strong> flags any vendor whose daily off-price listings jump by 100 or more versus that
        vendor&apos;s last daily run (shown in red). Available in the browser and desktop app for Keepa accounts;
        warehouse station accounts do not see this page.
      </>
    ),
  },
  {
    q: 'What gets flagged in Daily API runs: buy-box only or also non-buy-box sellers?',
    a: (
      <>
        Daily API runs flag both buy-box and non-buy-box sellers that are below MAP (the run scope is
        <code> buybox_and_non_buybox_below_map </code> for scheduled daily processing).
      </>
    ),
  },
  {
    q: 'Do Import Daily Run and Trigger Import Run Now (Express) send emails?',
    a: (
      <>
        Yes. Both paths run through the same uploaded-mode scheduler flow and include report generation and email sending
        when recipients and SMTP settings are configured correctly. Each <strong>new</strong> completed run can send its
        own email the same day (for example after countdown, then Trigger Import Run Now). The same job is never emailed
        twice.
      </>
    ),
  },
  {
    q: 'Why can Import Mode produce no results even when my file has off-MAP rows?',
    a: (
      <>
        Common causes are: uploaded file parse not completed yet, no overlap between uploaded UPCs and Manage UPCs, missing
        MAP entries for those UPCs, or seller exclusion filters. Check uploaded report status first, then confirm overlap
        and MAP coverage. Import Mode also rejects files where almost no UPCs have a numeric price in column H (parse
        status FAILED) — full Keepa product exports are not supported; use A=UPC, C=Title, F=Seller, H=Price, L=ASIN,
        U=Amazon link.
      </>
    ),
  },
  {
    q: 'Are Amazon URLs in reports the same for API, Express Jobs, and Upload?',
    a: (
      <>
        They are built by one shared URL formatter, but output depends on seller id quality:
        <ul className="list-disc pl-5 mt-2 space-y-1">
          <li>
            API/Express rows with real seller ids use seller-filtered URLs:
            <code> https://www.amazon.com/dp/ASIN?smid=SELLER_ID&amp;th=1&amp;psc=1</code>.
          </li>
          <li>
            Upload rows use the uploaded Amazon link (column U) or a clean ASIN URL when seller id is synthetic.
          </li>
        </ul>
      </>
    ),
  },
  {
    q: 'What is in the Tools section?',
    a: (
      <>
        Tools includes <strong>Micro Tools</strong>, <strong>Tracking Extractor</strong>,{' '}
        <strong>Manifest Generator</strong>, <strong>Keepa Column Checker</strong>, and{' '}
        <strong>Label Station</strong>, plus <strong>SPD Label Format Checker</strong>,{' '}
        <strong>LTL Label Format Checker</strong>, and <strong>Grade &amp; Resell SKUs</strong> for every signed-in
        user except hello@warehouserepublic.com.{' '}
        <strong>BC Tools</strong> holds <strong>FBA Box Contents</strong>,{' '}
        <strong>FBA Order Checker</strong>,{' '}
        <strong>Product Catalog Formatter</strong>, and{' '}
        <strong>Shipment Manager</strong> for every signed-in user except those same floor stations and Hello, plus{' '}
        <strong>Pack List and Manifest Generator</strong> for every signed-in user except hello@warehouserepublic.com, plus{' '}
        <strong>Freight Class</strong> for signed-in users who are allowed that tool.{' '}
        <strong>Label Station</strong> requires Keepa access or a warehouse-only account. Warehouse-only accounts also get{' '}
        <strong>Grade &amp; Resell SKUs</strong>, <strong>Pack List and Manifest Generator</strong>, and{' '}
        <strong>Freight Class</strong> (except hello@warehouserepublic.com).
      </>
    ),
  },
  {
    q: 'What is Micro Tools?',
    a: (
      <>
        Micro Tools is a shared shortcut board for external utilities and team links. Everyone signed in can browse entries;
        you can add new tools and edit or delete tools you created.
      </>
    ),
  },
  {
    q: 'What is Tracking Extractor?',
    a: (
      <>
        Tracking Extractor accepts carrier PDFs or ZIP archives, extracts tracking numbers, and exports them to Excel. Past
        scans are kept in history so you can reopen or delete previous uploads.
      </>
    ),
  },
  {
    q: 'What is Keepa Column Checker?',
    a: (
      <>
        Keepa Column Checker validates Keepa spreadsheets against the 63-column Keepa format, in the same order as the
        reference export. You can upload one or more .xlsx, .xlsm, .xls, or .csv files, or a .zip of them. Files with
        missing, extra, renamed, or out-of-order columns are flagged. Use Correct file to rebuild a spreadsheet so the 63
        Keepa columns come first; extra columns are kept at the end, and the corrected file can be downloaded.
      </>
    ),
  },
  {
    q: 'What is FBA Box Contents?',
    a: (
      <>
        FBA Box Contents turns an Amazon FBA Carton Detail report into a workbook with a Box Contents sheet (UPC, Box #,
        QTY, and a quantity pivot) and a Dimensions sheet. UPCs are stored as text; box numbers, quantities, and
        dimensions are stored as numbers. Access is allowlisted (Superadmin, Stephanie, Sunshine, Paolo, and John
        Bernard).
      </>
    ),
  },
  {
    q: 'What is FBA Order Checker?',
    a: (
      <>
        FBA Order Checker stores the yellow columns from the official Amazon FBA shipment .tsv: Shipment ID, Merchant
        SKU, external-id, and Shipped. Each upload is kept, even if you leave the page. Everyone with BC Tools access
        can see every upload and use the stored lines. A new upload does not delete someone else’s. You can remove only
        an upload you created. Scan the UPC, Merchant SKU, or printed FNSKU to count a unit; FNSKU scans use the Label
        Station catalog to find the matching shipment line.
      </>
    ),
  },
  {
    q: 'What is Manifest Generator?',
    a: (
      <>
        Manifest Generator turns a packing sheet into Amazon STA pack-group ZIP files for outbound shipments. Download
        the template from the tool, fill it in, then generate the pack-group archives. Available to all signed-in users
        under Tools.
      </>
    ),
  },
  {
    q: 'What is Pack List and Manifest Generator?',
    a: (
      <>
        Pack List and Manifest Generator turns the AMZ Manifest packing sheet into Amazon STA workbooks, one file per
        Vendor, Opt/Plc, and Pack Group, packaged as <strong>AMZ MANIFEST OUTPUT.zip</strong>. The same page also
        uploads a NetSuite Transfer Order packing sheet and downloads{' '}
        <strong>NETSUITE TRANSFER ORDER OUTPUT.xlsx</strong>. Access is open to every signed-in user except
        hello@warehouserepublic.com. Non-warehouse accounts find it under BC Tools.
      </>
    ),
  },
  {
    q: 'What is Product Catalog Formatter?',
    a: (
      <>
        Product Catalog Formatter accepts one or more Amazon shipment-plan files (the sheet with SKU, Title, FNSKU, and
        UPC/EAN/ISBN/JAN/CODABAR), or one or more WR SKU Update files (SKU, Description, UPC, FNSKU). Download produces
        one PRODUCTS workbook: UPC, SKU, fnsku, STYLE NAME, and Condition. The shipment-plan UPC label is removed. A WR
        SKU Update sets Condition to New and leaves dimensions out. A UPC that appears more than once is kept only from
        the first row. Available to all signed-in non-warehouse users under Tools.
      </>
    ),
  },
  {
    q: 'What is Shipment Manager?',
    a: (
      <>
        Shipment Manager lets you register a shipment, have teammates upload FBA exports into it, then compile one WR SKU
        Update sheet with duplicates removed. Registered shipments stay listed until deleted. Available to all signed-in
        non-warehouse users under Tools.
      </>
    ),
  },
  {
    q: 'What is Freight Class Calculator?',
    a: (
      <>
        Freight Class Calculator estimates NMFC freight class from density using XPO-compatible logic. Enter carton
        details manually or bulk-upload a workbook from the template. Available to every signed-in user except
        hello@warehouserepublic.com, including other warehouse-only station accounts.
      </>
    ),
  },
  {
    q: 'What is Label Station?',
    a: (
      <>
        Label Station is a scan-and-print tool for warehouse labeling. Staff scan a product <strong>UPC</strong>; the app
        looks up the product in the warehouse catalog and prints a formatted label to a Zebra printer (desktop app) or
        downloads a PDF (web browser). Use <strong>Scan mode</strong> to choose <strong>Auto-print</strong> (scan prints
        immediately; default) or <strong>Queue mode</strong> (scans build a list, then <strong>Print all</strong>). Each
        label shows FNSKU, a scannable barcode, UPC or SKU, condition, and product name. Use <strong>Print ID</strong> to
        choose <strong>Short SKU (Amazon)</strong> (default for everyone) or <strong>UPC (DNK)</strong> (allowlisted
        accounts only). Choose label size (small, medium, or large on 2.25&quot; × 1.25&quot; stock;{' '}
        <strong>Custom</strong> on 3&quot; × 3&quot; or 3&quot; × 2&quot; (3 inches wide, 2 inches tall) with an
        editable sold-as-set notice; <strong>Apparel</strong> on
        3&quot; × 2&quot; with a return-eligibility notice for single items) and printer resolution (203 or 300 dpi). The
        on-screen preview matches the physical label. Catalog managers with Keepa access can import or update products
        from Excel in the Product Catalog tab.
      </>
    ),
  },
  {
    q: 'What is the short-SKU rule on Label Station labels?',
    a: (
      <>
        Staff always scan the <strong>UPC</strong> barcode. With <strong>Print ID</strong> set to{' '}
        <strong>Short SKU (Amazon)</strong> (the default), if the catalog SKU has{' '}
        <strong>7 numeric digits or fewer</strong>{' '}
        (for example <code className="rounded bg-gray-100 px-1.5 py-0.5 text-xs">9990357</code>), the label prints that{' '}
        <strong>SKU</strong> under the barcode instead of the UPC. Longer SKUs print the UPC as before. Choose{' '}
        <strong>UPC (DNK)</strong> when labels go to DNK so the retail UPC always prints under the barcode for carton
        match (barcode stays FNSKU).
      </>
    ),
  },
  {
    q: 'When should I use Print ID UPC (DNK) on Label Station?',
    a: (
      <>
        Use <strong>UPC (DNK)</strong> when sending labels to DNK (or anyone who matches cartons by the retail UPC on
        the box). This option is limited to emails on the allowlist in{' '}
        <strong>User Management → Label Station — UPC (DNK) Print ID</strong>. Everyone else sees UPC (DNK) greyed out and
        stays on <strong>Short SKU (Amazon)</strong>. Allowed users: switch back to Short SKU after DNK jobs so Amazon
        labels stay correct. Allowlist changes apply when Label Station is opened or the window is focused again.
      </>
    ),
  },
  {
    q: 'What are Notifications?',
    a: (
      <>
        Notifications is the team feed for completed express and daily runs. Manage UPCs and Manage MAP updates (who
        changed which vendor, and previous → new counts) are sent to <strong>superadmin only</strong> for now. Click the{' '}
        <strong>bell icon</strong> in the top bar (or open <strong>Notifications</strong> from search) to see recent
        activity, mark items as read, or clear the list. The red badge shows how many unread items you have.
        Warehouse-only accounts do not see the notifications bell.
      </>
    ),
  },
  {
    q: 'How do I switch between light and dark mode?',
    a: (
      <>
        Click the <strong>palette</strong> button in the top bar and choose a theme, including{' '}
        <strong>Aqua Splash 2027</strong>. The same control appears on the landing and login pages before sign-in. Your
        choice is saved on this device and applies across every page. On first visit, the app follows your computer&apos;s
        light/dark system setting until you pick a theme.
      </>
    ),
  },
  {
    q: 'How does two-factor authentication work?',
    a: (
      <>
        Most staff accounts sign in with email, password, and a 6-digit code from an authenticator app (Google
        Authenticator, Authy, 1Password, etc.). On first login you scan a QR code labeled <strong>MSW Overwatch</strong>.
        Shared <strong>warehouse-only</strong> station logins skip MFA. After you are fully authenticated,{' '}
        <strong>48 hours</strong> without activity asks for a fresh TOTP code. To replace a lost phone, open the profile
        menu in the top bar and choose <strong>Reset authenticator</strong>, then scan the new QR code.
      </>
    ),
  },
  {
    q: 'How do I find a page quickly?',
    a: (
      <>
        Use the <strong>search box</strong> in the top bar. Type part of a page name (for example &quot;Express&quot;,
        &quot;MAP&quot;, or &quot;FAQ&quot;) and pick from the grouped results under Menu, Tools, or General.
        Warehouse-only accounts see a shorter list focused on Label Station, Grade &amp; Resell SKUs,
        Pack List and Manifest Generator, Freight Class, and General pages.
      </>
    ),
  },
  {
    q: 'Can I use MSW Overwatch on Windows without a browser?',
    a: (
      <>
        Yes. Click <strong>Download app</strong> in the top bar (browser only) to install the Windows desktop client. The
        Electron app includes the same features as the web UI, plus Label Station Zebra printing and an in-app{' '}
        <strong>Check for Updates</strong> button on the About page.
      </>
    ),
  },
  {
    q: 'What is in the General section?',
    a: (
      <>
        General includes <strong>About</strong> (version and feature overview), <strong>FAQ</strong> (this page),{' '}
        <strong>Feedback From Users</strong> (submit and review suggestions), and for superadmins{' '}
        <strong>User Management</strong> (accounts, permissions, maintenance access, and the UPC DNK Print ID allowlist).{' '}
        <strong>Live App Sessions</strong> and <strong>Audit Log</strong> are available only to superadmins.
      </>
    ),
  },
  {
    q: 'Who can manage the UPC (DNK) Print ID allowlist?',
    a: (
      <>
        Superadmins edit the list under <strong>User Management → Label Station — UPC (DNK) Print ID</strong>. Add or
        remove emails there; Short SKU (Amazon) stays available to everyone with Label Station access. Removals take
        effect when the user next opens or focuses Label Station.
      </>
    ),
  },
  {
    q: 'What is a warehouse-only account?',
    a: (
      <>
        Warehouse-only accounts are restricted logins for shared station PCs. The sidebar shows{' '}
        <strong>Label Station</strong>, <strong>Grade &amp; Resell SKUs</strong>,{' '}
        <strong>Pack List and Manifest Generator</strong>, <strong>Freight Class</strong>, and General
        pages (About, FAQ, Feedback) — not the full Menu. Hello@warehouserepublic does not see Grade &amp; Resell
        SKUs or Pack List and Manifest Generator.
      </>
    ),
  },
  {
    q: 'Why don’t I see Express Jobs, Daily Runs, or other Keepa pages?',
    a: (
      <>
        Those Menu items require Keepa access on your account. If you have a warehouse-only login, you will only see
        Label Station, Grade &amp; Resell SKUs, Pack List and Manifest Generator, Freight Class, and General.
        If Keepa pages are missing from a normal account, ask an administrator to enable the right permissions for your role.
      </>
    ),
  },
  {
    q: 'What happens when maintenance mode is on?',
    a: (
      <>
        A superadmin can put <strong>web only</strong>, <strong>Electron only</strong>, or{' '}
        <strong>both</strong> into maintenance. Users on those clients see a maintenance page and cannot use
        the app. <strong>Superadmins</strong> stay in. Other accounts on the maintenance access list in{' '}
        <strong>User Management</strong> can sign in and keep working. Scheduled Daily Run and Keepa Import
        off-price processing and emails keep running during maintenance.
      </>
    ),
  },
]

export default function JobAids() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">FAQ</h1>
        <p className="mt-1 text-sm text-gray-500">
          Common questions about {APP_NAME} Menu, Tools, General, appearance, and account access — aligned with the{' '}
          <Link to="/about" className="text-[#404040] font-medium underline">
            About
          </Link>{' '}
          page.
        </p>
      </div>

      <div className="space-y-3">
        {FAQ_ITEMS.map(({ q, a }) => (
          <details
            key={q}
            className="group card border border-gray-200/80 rounded-xl p-0 overflow-hidden shadow-sm open:shadow-md transition-shadow"
          >
            <summary className="cursor-pointer list-none px-5 py-4 font-semibold text-gray-900 flex items-center justify-between gap-3 hover:bg-gray-50/80 [&::-webkit-details-marker]:hidden">
              <span>{q}</span>
              <span className="text-gray-400 text-xl leading-none shrink-0 group-open:rotate-180 transition-transform">
                ▼
              </span>
            </summary>
            <div className="px-5 pb-5 pt-0 text-sm text-gray-600 leading-relaxed border-t border-gray-100">
              <div className="pt-4">{a}</div>
            </div>
          </details>
        ))}
      </div>

      <p className="text-xs text-gray-400">
        Keepa-related Menu items and Label Station require the right account access; most other Tools are available to
        signed-in non-warehouse users. Warehouse-only accounts see Label Station, Grade &amp; Resell
        SKUs, Pack List and Manifest Generator, Freight Class, and General.
      </p>
    </div>
  )
}
