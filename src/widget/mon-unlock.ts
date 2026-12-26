import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import {
  UnlockService,
  OnchainUnlockService,
  WalletManager,
  monadMainnet,
  formatMon,
  isPlainAmount,
  parseMonAmount,
  parseUsdAmount,
  truncateAddress,
  hasReliableInjectedProvider,
  buildCheckoutUrl,
  getCheckoutBaseUrl,
  isCheckoutMessage,
  readFiatReturnFromLocation,
  clearFiatReturnParams,
  readWalletReturnFromLocation,
  takePaidBodyHandoff,
  SAME_TAB_PARAM,
  rememberPurchase,
  recallPurchase,
  forgetPurchase,
  type Article,
  type WalletState,
  looksLikeHtml,
  sanitizeRichHtml,
  resolvePaymentAsset,
  resolveSubscriptionContract,
  subscribeOnchain,
  subscriptionContractFor,
  transferUsdcToWriter,
  cardUnlockNftCopy,
  explorerTxUrl,
  fetchArticleNftConfig,
  mintArticleNft,
  receiptMintable,
  RECEIPT_CHECK_RETRY_MS,
  type ArticleNftConfig,
} from "../core/index.js";
import { createWalletClient, custom, type Address } from "viem";
import type { Eip1193Provider } from "../core/wallet.js";
import {
  establishReaderSession,
  READER_SESSION_HEADER,
  readStoredReaderSession,
} from "../core/reader-session.js";
import {
  checkFiatSession,
  isFinalSubscriptionRejection,
  rememberedPurchaseApplies,
  stateAfterAccountSwitch,
  unlockedAfterOnchainCheck,
  withConnectedReader,
} from "../core/widget-entitlement.js";
import "./styles.css";
import { holdStart, PAID_HOLD_MS, readPaidHold, writePaidHold } from "../core/paid-hold.js";
import { isUnlockContractAddress } from "../core/article-contract.js";
import { SUPABASE_FUNCTIONS_URL, supabasePublicHeaders } from "../core/publish-auth.js";
import { cardAvailableFor, cardMinimumLabel, usdAmountText } from "../core/article-price.js";
import {
  EXPRESS_PAID_UNCONFIRMED,
  expressPaidNote,
  expressPayEligible,
  expressPayHint,
  deviceMayHaveApplePay,
  walletHandoffEligible,
  walletHandoffHint,
  type ExpressWallets,
} from "../core/express-pay.js";
import { loadCardReader, signedInCardToken } from "../core/card-signin.js";
import { fiatSessionKey } from "../core/early-pay.js";
import type { ExpressPayHandle } from "./express-pay.js";
import { expressPayPriceCents } from "../core/express-pay.js";
import { paySignedUnlock, signedUnlockRecorded } from "../core/signed-pay.js";
import { getUsdcBalance } from "../core/swap-usdc-to-mon.js";

/**
 * Embeddable paywall — paste on any site, no JavaScript required.
 *
 * <mon-unlock article-id="post-1" title="..." author="..." price="5">
 *   <div slot="teaser">Free preview...</div>
 *   <div slot="body">Full article...</div>
 * </mon-unlock>
 */
import { type CheckoutPay, isCheckoutPaidNotice, isCheckoutPaidPendingNotice, PAID_ACCOUNT_PARAM, PAID_ARTICLE_PARAM, PAID_AT_PARAM, PAID_SESSION_PARAM, PAID_WAIT_PARAM, paymentSiteAllowed, SITE_NOT_VERIFIED_MESSAGE } from "../core/checkout-protocol.js";
import { frameOriginParam, framedParentOrigin, hostedArticleUrl, isFramed, SUBSCRIBE_PARAM, SUBSCRIBED_PARAM } from "../core/embed-frame.js";

/** Shown when the wallet can't switch to the payment network before signing. */
const WRONG_NETWORK_MESSAGE =
  "Your wallet is on a different network. Open your wallet, switch to the network for this payment, then tap Pay again.";

/** Window event: a card session token was stored for this article id; its widget should pick it up. */
const FIAT_TOKEN_EVENT = "op-fiat-token";

@customElement("mon-unlock")
export class MonUnlock extends LitElement {
  @property({ type: String, attribute: "article-id" }) articleId = "";
  @property({ type: String }) title = "";
  @property({ type: String }) author = "";
  /** ISO date shown beside the author; no date is shown without it */
  @property({ type: String }) published = "";
  /** Price in MON, e.g. "5" or "0.5" */
  @property({ type: String }) price = "1";
  @property({ type: String }) theme: "light" | "dark" = "light";
  /** Contract address (enables real on-chain payments) */
  @property({ type: String, attribute: "unlock-contract" }) unlockContract = "";
  /** Publisher signature authorizing this embed (required with unlock-contract) */
  @property({ type: String, attribute: "embed-sig" }) embedSig = "";
  /** "usdc" = USD price settled in USDC; omit/mon = legacy MON */
  @property({ type: String, attribute: "payment-asset" }) paymentAsset = "";
  /** WalletConnect Project ID (enables mobile connection via WalletConnect) */
  @property({ type: String, attribute: "walletconnect-project-id" }) walletConnectProjectId = "";
  /** Writer wallet — used for subscribe-to-this-writer */
  @property({ type: String }) publisher = "";
  /** Monthly plan label override, e.g. "5" meaning $5/mo */
  @property({ type: String, attribute: "subscription-price" }) subscriptionPrice = "";
  /** "false" hides the one-article buy button */
  @property({ type: String, attribute: "allow-a-la-carte" }) allowALaCarteAttr = "";

  @state() private article: Article | null = null;
  @state() private wallet: WalletState = { connected: false, address: null };
  @state() private unlocked = false;
  @state() private loading = false;
  @state() private error: string | null = null;
  @state() private txHash: string | null = null;
  @state() private fetchedBody: string | null = null;
  @state() private fiatSession: string | null = null;
  /** The server's last answer: the card session doesn't open this article. */
  private fiatDenied = false;
  /** Server-confirmed entitlements; an on-chain "no" must not hide these. */
  private fiatEntitled = false;
  private serverEntitledFor: string | null = null;
  private chainReturnVerified = false;
  /** Wallet the chain confirmation belongs to. A different account does not keep it. */
  private chainReturnFor: string | null = null;
  /** A purchase made on this device, confirmed on-chain. Kept across wallet switches. */
  private deviceOwned = false;
  @state() private accessReason: "purchase" | "subscription" | "locked" | "subscribe_only" | null =
    null;
  @state() private canPurchase = true;
  @state() private planOffered = false;
  /** Buyable article: subscribe choices stay folded behind a small link. */
  @state() private subscribeOpen = false;
  /** Back from card checkout with a new subscription; the reader still has to sign in to read. */
  @state() private justSubscribed = false;
  @state() private planLabel = "";
  @state() private planUsdc = "0";
  /** subscriptionContract from the writer's plan API, if the server has one. */
  private planContract = "";
  @state() private writerAddress = "";
  @state() private subscriptionBusy = false;

  @state() private urlCopied = false;
  @state() private checkoutOpen = false;
  /** Framed embed: checkout opened in a new tab. */
  @state() private framedCheckoutStarted = false;
  /** Framed embed: the new tab was blocked, so the reader gets a link to tap. */
  @state() private framedCheckoutUrl: string | null = null;
  /** Framed embed: checkout said this article is paid; it reads on Open Paywall. */
  @state() private framedPaid = false;
  @state() private showMetaMaskHelp = false;
  @state() private downloadBusy = false;
  @state() private nftConfig: ArticleNftConfig | null = null;
  @state() private nftBusy = false;
  @state() private nftError: string | null = null;
  @state() private nftTxHash: string | null = null;
  /** Whether the NFT contract would let this wallet mint a receipt; null while unknown. */
  @state() private receiptOk: boolean | null = null;
  private receiptCheckKey = "";

  /** One-tap wallet button: idle until it starts, then loading, ready (wallets) or none. */
  @state() private expressState: "idle" | "loading" | "ready" | "none" = "idle";
  @state() private expressWallets: ExpressWallets = null;
  @state() private expressBusy = false;
  /** Shown after a one-tap payment opens the article. */
  @state() private expressNote: string | null = null;
  /** Checking whether the card buyer signed in on this device owns this article. */
  @state() private signedInCheck = "";
  /** The tab opened from a frame is the email sign-in, not checkout. */
  @state() private framedSignin = false;
  /** Stripe's button lives here; the node stays put so its frame never reloads. */
  private expressHost: HTMLDivElement | null = null;
  private expressHandle: ExpressPayHandle | null = null;
  private expressFor = "";
  /** A redirected wallet payment is being confirmed; don't start a new one meanwhile. */
  private expressReturnPending = false;
  /** A redirected wallet payment was made but couldn't be confirmed: don't offer a second one. */
  private expressReturnUnconfirmed = false;
  /** With ?pay_debug=1 the paywall says why the one-tap button did or didn't show. */
  @state() private expressDebug: string | null = null;

  private walletManager = new WalletManager();
  private readerSession: { token: string; address: string; expiresAt: number; scope: string } | null = null;
  private sessionFlight: { address: string; promise: Promise<string | null> } | null = null;
  private unlockService: UnlockService | OnchainUnlockService = new UnlockService();
  private isOnchain = false;
  private unsubWallet?: () => void;
  private checkoutPopup: Window | null = null;
  private popupWatch: ReturnType<typeof setInterval> | null = null;
  private loadingSafetyTimer: ReturnType<typeof setTimeout> | null = null;
  private onCheckoutMessage = (event: MessageEvent) => {
    void this.handleCheckoutMessage(event);
  };
  /** Another widget on this page confirmed a payment that was for this article. */
  private onFiatToken = (event: Event) => {
    const id = (event as CustomEvent<{ articleId?: string }>).detail?.articleId;
    if (!id || id !== this.articleId.trim() || this.unlocked) return;
    this.restoreFiatSession();
  };
  /** Safari back/forward cache can freeze the page mid-checkout with buttons stuck. */
  private onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted && !this.checkoutOpen) return;
    this.checkoutOpen = false;
    this.checkoutPopup = null;
    if (this.unlocked) return;
    this.loading = false;
    this.clearLoadingSafetyTimer();
    if (this.fiatSession) {
      void this.verifyFiatAccess();
    } else {
      this.restoreFiatSession();
      // Back from checkout to a page the browser kept: it may have charged in the meantime.
      if (!this.fiatSession) this.resumePaidHold(this.articleId.trim());
      void this.openSignedInPurchase();
    }
  };

  override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("message", this.onCheckoutMessage);
    window.addEventListener("pageshow", this.onPageShow);
    window.addEventListener(FIAT_TOKEN_EVENT, this.onFiatToken);
    this.unsubWallet = this.walletManager.subscribe((s) => {
      this.applyWallet(s);
      void this.refreshPlanAndAccess();
      if (this.isOnchain) {
        void this.verifyOnchain();
      } else {
        this.checkAccess();
      }
    });
    this.loadArticle();
    this.openSubscribeFromLink();
    this.consumeFiatReturnParams();
    void this.consumeWalletReturnParams();
    void this.restoreRememberedPurchase();
    this.restoreFiatSession({ saved: true });
    void this.openSignedInPurchase();
    void this.refreshPlanAndAccess();
    void this.loadNftConfig();
  }

  /** A framed embed's Subscribe link lands here with the subscribe choices open. */
  private openSubscribeFromLink() {
    if (isFramed()) return;
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get(SUBSCRIBE_PARAM) !== "1") return;
      this.subscribeOpen = true;
      this.justSubscribed = params.get(SUBSCRIBED_PARAM) === "ok";
    } catch {
      /* ignore */
    }
  }

  private async loadNftConfig() {
    try {
      this.nftConfig = await fetchArticleNftConfig();
    } catch {
      this.nftConfig = { ok: true, configured: false, contract: "", chainId: 143 };
    }
  }

  /** After mobile same-tab checkout, article URL includes mon_fiat_session. */
  private consumeFiatReturnParams() {
    const returned = readFiatReturnFromLocation();
    if (!returned) return;
    if (this.articleId && returned.articleId !== this.articleId.trim()) {
      return;
    }
    this.persistFiatSession(returned.fiatSession);
    clearFiatReturnParams();
    // Do not rely only on localStorage restore — Safari private mode / quota
    // can fail writes while this.fiatSession is already set in memory.
    void this.verifyFiatAccess();
  }

  /** Keep a chain-confirmed purchase on this device so a revisit stays unlocked. */
  private rememberThisPurchase(wallet: string) {
    if (!this.article?.id) return;
    rememberPurchase(this.article.id, wallet, this.slotHtml("body") ? null : this.fetchedBody);
  }

  /**
   * A reader who bought this article on this device earlier: unlock again once
   * the chain confirms the saved wallet still owns it. An email (Privy) wallet
   * lives only in checkout, so without this the reader would see the paywall
   * again on every visit.
   */
  private async restoreRememberedPurchase() {
    if (!this.isOnchain || !this.article?.id) return;
    const articleId = this.article.id;
    const saved = recallPurchase(articleId);
    if (!saved) return;
    let owned = false;
    try {
      owned = await this.paidFor(
        articleId,
        saved.wallet
      );
    } catch {
      return; // network trouble: keep the memory for next time
    }
    if (!owned) {
      forgetPurchase(articleId);
      return;
    }
    if (this.article?.id !== articleId) return;
    // This device bought it and the chain agrees: keep it unlocked here even
    // when another wallet (for example a desktop extension) is connected.
    this.deviceOwned = true;
    if (this.unlocked && (this.fetchedBody || this.slotHtml("body"))) return;
    this.noteChainReturn(saved.wallet);
    this.unlocked = true;
    if (saved.body && !this.slotHtml("body") && !this.fetchedBody) {
      this.fetchedBody = saved.body;
    } else if (!this.fetchedBody) {
      await this.fetchBodyIfNeeded();
    }
  }

  /**
   * After a same-tab (mobile) crypto checkout the article URL names the wallet
   * that paid. That is only a hint: unlock when the chain says this wallet
   * unlocked this article.
   */
  private async consumeWalletReturnParams() {
    const returned = readWalletReturnFromLocation();
    if (!returned) return;
    if (this.articleId && returned.articleId !== this.articleId.trim()) return;
    clearFiatReturnParams();
    if (!this.isOnchain || !this.article?.id) return;
    let ok = false;
    try {
      ok = await this.paidFor(
        this.article.id,
        returned.wallet
      );
    } catch {
      ok = false;
    }
    if (!ok) return;
    if (!rememberedPurchaseApplies(returned.wallet, this.wallet.address)) return;
    this.noteChainReturn(returned.wallet);
    this.unlocked = true;
    // Checkout (same origin) may have left the paid body: the chain just
    // confirmed this wallet paid, and this page may have no wallet that can
    // sign for it. Rendering still sanitizes it.
    const handoff = takePaidBodyHandoff(this.article.id, returned.wallet);
    if (handoff && !this.slotHtml("body") && !this.fetchedBody) {
      this.fetchedBody = handoff;
    } else {
      await this.fetchBodyIfNeeded();
    }
    this.rememberThisPurchase(returned.wallet);
    this.emit("mon:unlocked", {
      article: this.article,
      record: {
        articleId: this.article.id,
        wallet: returned.wallet,
        unlockedAt: Date.now(),
        mode: "onchain" as const,
      },
    });
  }

  private fiatStorageKey(articleId: string) {
    return fiatSessionKey(articleId);
  }

  /** `saved`: the token is from an earlier visit, not a payment made just now. */
  private restoreFiatSession(opts?: { saved?: boolean }) {
    if (!this.articleId || typeof localStorage === "undefined") return;
    try {
      const token = localStorage.getItem(this.fiatStorageKey(this.articleId));
      if (token) {
        const alreadyLoaded = this.fiatSession === token;
        this.fiatSession = token;
        // consumeFiatReturnParams may have already started verify for this token.
        if (!alreadyLoaded) void this.verifyFiatAccess(opts);
      }
    } catch {
      /* ignore */
    }
  }

  /**
   * A card buyer who signed in with their email on Open Paywall: open what
   * that email bought, before any payment button shows.
   */
  private async openSignedInPurchase() {
    const articleId = this.article?.id;
    if (!articleId || !this.isOnchain || this.unlocked || this.fiatSession || isFramed()) return;
    // The sign-in is kept on Open Paywall's own pages only.
    if (!this.inOwnEmbedFrame() || this.signedInCheck === articleId) return;
    this.signedInCheck = articleId;
    const token = await signedInCardToken(articleId);
    // The page moved to another article, which runs its own check.
    if (this.signedInCheck !== articleId) return;
    this.signedInCheck = "";
    if (!token || this.article?.id !== articleId || this.unlocked || this.fiatSession) return;
    this.persistFiatSession(token);
    void this.verifyFiatAccess({ saved: true });
  }

  private persistFiatSession(token: string) {
    this.fiatSession = token;
    if (this.articleId) this.storeFiatSessionFor(this.articleId, token);
  }

  private storeFiatSessionFor(articleId: string, token: string) {
    if (!articleId || typeof localStorage === "undefined") return;
    this.savePaidPending(articleId, null);
    try {
      localStorage.setItem(this.fiatStorageKey(articleId), token);
    } catch {
      /* ignore */
    }
  }

  /**
   * A one-tap wallet payment that needed a redirect comes back to the article
   * page with Stripe's session id. Trade it for the card session token.
   */
  /** True when the page came back from a payment (handled here). */
  private consumeExpressReturn(): boolean {
    if (typeof window === "undefined" || isFramed()) return false;
    let url: URL;
    let ownPage = false;
    try {
      url = new URL(window.location.href);
      ownPage = url.origin === new URL(getCheckoutBaseUrl()).origin;
    } catch {
      return false;
    }
    // Stripe's own redirect lands only on our article page; checkout sends
    // the reader back anywhere with its own param after a charge that didn't unlock.
    const paidArticle = url.searchParams.get(PAID_ARTICLE_PARAM)?.trim() ?? "";
    // Another widget on this page may own it: leave it in the URL for that one.
    const paidParam =
      paidArticle && paidArticle === this.articleId.trim() ? url.searchParams.get(PAID_SESSION_PARAM)?.trim() ?? "" : "";
    const stripeParam = ownPage ? url.searchParams.get("session_id")?.trim() ?? "" : "";
    const fromCheckout = paidParam.startsWith("cs_");
    const sessionId = fromCheckout ? paidParam : stripeParam;
    if (!sessionId.startsWith("cs_")) return false;
    const account = (fromCheckout
      ? url.searchParams.get(PAID_ACCOUNT_PARAM)
      : url.searchParams.get("stripe_account"))?.trim() ?? "";
    if (fromCheckout) {
      url.searchParams.delete(PAID_SESSION_PARAM);
      url.searchParams.delete(PAID_ACCOUNT_PARAM);
      url.searchParams.delete(PAID_ARTICLE_PARAM);
    } else {
      url.searchParams.delete("session_id");
      url.searchParams.delete("stripe_account");
    }
    try {
      window.history.replaceState(window.history.state, "", url.toString());
    } catch {
      /* ignore */
    }
    // Checkout already tried for a minute: say so now. A fresh Stripe return checks first.
    const mayFinishLate = !fromCheckout || url.searchParams.get(PAID_WAIT_PARAM) === "1";
    const startedAt = fromCheckout ? url.searchParams.get(PAID_AT_PARAM) : null;
    url.searchParams.delete(PAID_WAIT_PARAM);
    url.searchParams.delete(PAID_AT_PARAM);
    try {
      window.history.replaceState(window.history.state, "", url.toString());
    } catch {
      /* ignore */
    }
    this.notePaidPending(this.articleId.trim(), sessionId, account, fromCheckout, !mayFinishLate, true, holdStart(startedAt));
    return true;
  }

  /** A charge for this article that hasn't unlocked yet, kept for PAID_HOLD_MS. */
  private readPaidPending(articleId: string): { sessionId: string; account: string; strict?: boolean; fromLink?: boolean; at?: number } | null {
    if (!articleId) return null;
    // This page's own copy, in case storage is blocked.
    const held = this.paidPendingHeld.get(articleId);
    if (held && Date.now() - held.at <= PAID_HOLD_MS) return held;
    if (held) this.paidPendingHeld.delete(articleId);
    return readPaidHold(articleId);
  }

  /** When a sessionless hold (from an unchecked frame notice) started; 0 when none. */
  private heldAt = 0;

  private heldKey(articleId: string) {
    return `op-paid-held:${articleId}`;
  }

  /** A sessionless hold for this article, kept across reloads: its start time, or 0. */
  private readHeld(articleId: string): number {
    if (!articleId) return 0;
    let at = this.heldAt && articleId === this.articleId.trim() ? this.heldAt : 0;
    if (!at && typeof localStorage !== "undefined") {
      try {
        at = Number(localStorage.getItem(this.heldKey(articleId))) || 0;
      } catch {
        at = 0;
      }
    }
    return at && at <= Date.now() && Date.now() - at < PAID_HOLD_MS ? at : 0;
  }

  private saveHeld(articleId: string, at: number) {
    this.heldAt = at;
    if (!articleId || typeof localStorage === "undefined") return;
    try {
      if (at) localStorage.setItem(this.heldKey(articleId), String(at));
      else localStorage.removeItem(this.heldKey(articleId));
    } catch {
      /* this page still knows */
    }
  }

  private paidPendingHeld = new Map<
    string,
    { sessionId: string; account: string; strict?: boolean; fromLink?: boolean; at: number }
  >();

  private savePaidPending(articleId: string, value: { sessionId: string; account: string; strict?: boolean; fromLink?: boolean; at?: number } | null) {
    if (!articleId) return;
    // The same charge keeps its first start time, so passing it around can't stretch the hold.
    if (value) {
      const prior = this.readPaidPending(articleId);
      const at = value.at ?? (prior?.sessionId === value.sessionId ? prior.at : undefined) ?? Date.now();
      const hold = { ...value, at };
      this.paidPendingHeld.set(articleId, hold);
      writePaidHold(articleId, hold);
    } else {
      this.paidPendingHeld.delete(articleId);
      writePaidHold(articleId, null);
    }
  }

  /** Checkout links for this article carry the charge, so checkout opens in its paid state. */
  private paidPendingParams(): {
    paidSession?: string;
    paidAccount?: string;
    paidWait?: boolean;
    paidHeld?: boolean;
    paidAt?: number;
  } {
    const pending = this.readPaidPending(this.articleId.trim());
    // Told by checkout that a charge is waiting, without its session (an unchecked frame).
    if (!pending) {
      // Only while that hold lasts, with its start, so checkout can't start a new one.
      const heldAt = this.readHeld(this.articleId.trim());
      return heldAt ? { paidHeld: true, paidAt: heldAt } : {};
    }
    return {
      paidSession: pending.sessionId,
      ...(pending.account ? { paidAccount: pending.account } : {}),
      ...(pending.strict ? {} : { paidWait: true }),
      ...(pending.at ? { paidAt: pending.at } : {}),
    };
  }

  /** Charged for this article but not unlocked: remember it, stop offering payment, keep checking. */
  private notePaidPending(
    articleId: string,
    sessionId: string,
    account: string,
    showNow: boolean,
    strict: boolean,
    /** From the page's link rather than a checkout message. */
    fromLink = false,
    /** When the hold started, as checkout reported it. */
    at?: number | string | null
  ) {
    if (!articleId || !sessionId.startsWith("cs_")) return;
    const acct = /^acct_[A-Za-z0-9]{6,64}$/.test(account) ? account : "";
    // "strict": Stripe already said paid, so "not paid" later means it never was this charge.
    this.savePaidPending(articleId, { sessionId, account: acct, strict, fromLink, at: holdStart(at) });
    if (articleId !== this.articleId.trim()) return;
    if (showNow) this.showPaidPending();
    void this.watchPaidPending(articleId);
  }

  private showPaidPending() {
    this.expressReturnUnconfirmed = true;
    this.error = EXPRESS_PAID_UNCONFIRMED;
    this.requestUpdate();
    // The hold ends on its own, counted from when it started: payment comes back once nothing is waiting.
    const articleId = this.articleId.trim();
    const startedAt = this.readPaidPending(articleId)?.at || this.readHeld(articleId) || Date.now();
    window.setTimeout(() => {
      if (
        this.articleId.trim() === articleId &&
        this.expressReturnUnconfirmed &&
        !this.readPaidPending(articleId) &&
        !this.readHeld(articleId)
      ) {
        this.dropPaidPending(articleId);
      }
    }, Math.max(0, startedAt + PAID_HOLD_MS - Date.now()) + 1000);
  }

  /**
   * Once per article, as soon as the tag is complete (frameworks may set
   * attributes or slots late): come back from a payment, or a charge for this
   * article that is still waiting.
   */
  private checkPaidReturn() {
    const id = this.articleId?.trim() ?? "";
    if (!id || !this.article || this.paidCheckedFor === id) return;
    this.paidCheckedFor = id;
    if (this.consumeExpressReturn()) return;
    this.resumePaidHold(id);
  }

  /** A charge for this article is still waiting: no payment here, and keep checking it. */
  private resumePaidHold(id: string) {
    if (this.readPaidPending(id)) {
      this.showPaidPending();
      void this.watchPaidPending(id);
    } else if (this.readHeld(id)) {
      this.heldAt = this.readHeld(id);
      this.showPaidPending();
    }
  }

  /** The article whose return params and stored charge this page has looked at. */
  private paidCheckedFor = "";

  /** The article whose stuck charge this page is checking now. */
  private paidWatchArticle = "";

  /** Keep asking for about a minute whether the charge has unlocked the article. */
  private async watchPaidPending(articleId: string) {
    if (this.paidWatchArticle === articleId) return;
    this.paidWatchArticle = articleId;
    try {
      // For as long as the hold lasts (it expires on its own): often at first, then every 30 seconds.
      for (let round = 0; ; round++) {
        if (round > 0) await new Promise((r) => setTimeout(r, round < 6 ? 10_000 : 30_000));
        if (this.articleId.trim() !== articleId) return;
        const pending = this.readPaidPending(articleId);
        if (!pending) {
          if (this.expressReturnUnconfirmed && this.articleId.trim() === articleId) this.dropPaidPending(articleId);
          return;
        }
        const outcome = await this.confirmPaidSession(articleId, pending.sessionId, pending.account, pending.strict === true);
        if (outcome === "unlocked") return;
        // That one wasn't a payment; a newer charge may have come in meanwhile: keep checking it.
        if (outcome === "not_paid") {
          if (this.readPaidPending(articleId)) continue;
          return;
        }
        if (this.articleId.trim() === articleId && !this.expressReturnUnconfirmed) this.showPaidPending();
      }
    } finally {
      if (this.paidWatchArticle === articleId) this.paidWatchArticle = "";
    }
  }

  private dropPaidPending(articleId: string) {
    this.savePaidPending(articleId, null);
    this.saveHeld(articleId, 0);
    if (this.articleId.trim() === articleId) {
      this.expressReturnUnconfirmed = false;
      if (this.error === EXPRESS_PAID_UNCONFIRMED) this.error = null;
    }
    this.requestUpdate();
  }

  /** Trade a paid Stripe session for access. */
  private async confirmPaidSession(
    articleId: string,
    sessionId: string,
    account: string,
    strict: boolean
  ): Promise<"unlocked" | "not_paid" | "unpaid" | "waiting"> {
    let result: {
      token: string | null;
      notPaid: boolean;
      unpaid: boolean;
      other?: { articleId: string; token: string };
    } = { token: null, notPaid: false, unpaid: false };
    const current = this.articleId.trim() === articleId;
    if (current) this.expressReturnPending = true;
    try {
      const { confirmPaidStatus } = await import("./express-pay.js");
      result = await confirmPaidStatus(getCheckoutBaseUrl(), sessionId, account || undefined, 5, strict, articleId);
    } catch {
      /* try again next round */
    } finally {
      // Still waiting: put the hold up in the same step, so no render offers payment in between.
      if (current && !result.token && !result.notPaid && this.articleId.trim() === articleId && !this.expressReturnUnconfirmed) {
        this.showPaidPending();
      }
      if (current) this.expressReturnPending = false;
    }
    if (result.other) {
      // Another widget on this page was paid for: give it the token.
      this.storeFiatSessionFor(result.other.articleId, result.other.token);
      window.dispatchEvent(new CustomEvent(FIAT_TOKEN_EVENT, { detail: { articleId: result.other.articleId } }));
    }
    if (result.notPaid) {
      // Never a payment for this article (or not ours): stop waiting, unless a newer charge came in meanwhile.
      if (this.readPaidPending(articleId)?.sessionId === sessionId) this.dropPaidPending(articleId);
      return "not_paid";
    }
    if (!result.token) {
      this.requestUpdate();
      return result.unpaid ? "unpaid" : "waiting";
    }
    if (this.articleId.trim() !== articleId) {
      // The page moved on: keep the token for the article that was paid for.
      this.storeFiatSessionFor(articleId, result.token);
      this.requestUpdate();
      return "unlocked";
    }
    this.expressReturnUnconfirmed = false;
    if (this.error === EXPRESS_PAID_UNCONFIRMED) this.error = null;
    this.persistFiatSession(result.token);
    void this.verifyFiatAccess();
    return "unlocked";
  }

  private clearLoadingSafetyTimer() {
    if (this.loadingSafetyTimer != null) {
      clearTimeout(this.loadingSafetyTimer);
      this.loadingSafetyTimer = null;
    }
  }

  private armLoadingSafetyTimer(message: string) {
    this.clearLoadingSafetyTimer();
    this.loadingSafetyTimer = setTimeout(() => {
      this.loadingSafetyTimer = null;
      if (!this.loading || this.unlocked) return;
      this.loading = false;
      this.checkoutOpen = false;
      this.error = message;
    }, 20_000);
  }

  /** " · 12/21/2026", or nothing when the page gave no usable date. */
  private publishedLabel(): string {
    const date = new Date(this.published.trim());
    return Number.isNaN(date.getTime()) ? "" : ` · ${date.toLocaleDateString()}`;
  }

  /** Who unlocked, for the line after unlock. Empty when nothing is connected. */
  private unlockedStatusLabel(): string {
    if (this.wallet.address) return ` · ${truncateAddress(this.wallet.address)}`;
    if (this.fiatSession) return " · Card / Apple Pay";
    return "";
  }

  /** Fiat (Stripe) entitlement — no wallet required. */
  private async verifyFiatAccess(opts?: { saved?: boolean }) {
    if (!this.article || !this.fiatSession) return;
    const article = this.article;
    const token = this.fiatSession;
    // The page can move on to another article while this one is being checked.
    const current = () => this.article?.id === article.id && this.fiatSession === token;
    this.loading = true;
    this.error = null;
    this.checkoutOpen = false;
    this.armLoadingSafetyTimer("Unlock is taking too long. Pull to refresh and try again.");
    try {
      const ok = await this.confirmFiatSession(token);
      if (!current()) return;
      if (ok) {
        this.unlocked = true;
        this.emit("mon:unlocked", {
          article: this.article,
          record: {
            articleId: this.article.id,
            wallet: null,
            unlockedAt: Date.now(),
            mode: "fiat" as const,
            fiatSession: this.fiatSession,
          },
        });
      } else if (opts?.saved && this.fiatDenied) {
        // An earlier card payment that no longer opens this article (refunded,
        // for example). Offer the usual ways to pay. The token stays stored, so
        // the article opens again if that payment becomes good again.
        this.fiatSession = null;
      } else {
        this.error = "Payment received, but the article could not be loaded. Try again in a moment.";
      }
    } finally {
      if (this.article?.id === article.id) {
        this.clearLoadingSafetyTimer();
        this.loading = false;
      }
    }
  }

  /**
   * A card session unlocks only after the server confirms it. A body already in
   * the page is not proof of payment, and neither is a session token in the URL.
   */
  private async confirmFiatSession(token: string): Promise<boolean> {
    if (!this.article) return false;
    const check = await checkFiatSession({
      baseUrl: getCheckoutBaseUrl(),
      articleId: this.article.id,
      fiatSession: token,
      maxAttempts: 4,
    });
    this.fiatDenied = check === "denied";
    if (check === "denied") {
      this.fiatEntitled = false;
      return false;
    }
    if (check === "unreachable") {
      // The article-body function checks the session too, so a body it returns
      // is still proof. A slotted body alone is not.
      if (this.fetchedBody || this.slotHtml("body")) return false;
      const ok = await this.fetchBodyIfNeeded({ fiatSession: token, maxAttempts: 4 });
      if (ok) this.fiatEntitled = true;
      return ok;
    }
    this.fiatEntitled = true;
    if (this.slotHtml("body")) return true;
    return this.fetchBodyIfNeeded({ fiatSession: token, maxAttempts: 4 });
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("message", this.onCheckoutMessage);
    window.removeEventListener("pageshow", this.onPageShow);
    window.removeEventListener(FIAT_TOKEN_EVENT, this.onFiatToken);
    this.clearLoadingSafetyTimer();
    this.closeCheckoutUi();
    this.unsubWallet?.();
    this.resetExpressPay();
  }

  override updated(changed: Map<string, unknown>) {
    if (
      changed.has("articleId") ||
      changed.has("title") ||
      changed.has("author") ||
      changed.has("price") ||
      changed.has("unlockContract") ||
      changed.has("paymentAsset") ||
      changed.has("embedSig")
    ) {
      if (changed.has("articleId")) {
        this.framedPaid = false;
        this.heldAt = 0;
        // A stuck payment for the last article must not hide payment for this one
        // (the first render has no last article).
        if (this.expressReturnUnconfirmed && changed.get("articleId")) {
          this.expressReturnUnconfirmed = false;
          if (this.error === EXPRESS_PAID_UNCONFIRMED) this.error = null;
        }
        this.framedCheckoutStarted = false;
        this.framedCheckoutUrl = null;
        this.expressNote = null;
      }
      this.loadArticle();
      // Another article in the same tag: its own card purchase and writer plan.
      if (changed.get("articleId")) {
        this.restoreFiatSession({ saved: true });
        void this.openSignedInPurchase();
        void this.refreshPlanAndAccess();
      }
      // Other attribute changes reload the article too: keep the charged note.
      if (this.expressReturnUnconfirmed && !this.unlocked && this.article && !this.error) {
        this.error = EXPRESS_PAID_UNCONFIRMED;
      }
    }
    // Opened another way (card token, wallet, crypto): the waiting charge needs nothing more.
    if (this.unlocked && this.expressReturnUnconfirmed) this.dropPaidPending(this.articleId.trim());
    this.checkReceiptMintable();
    this.maybeStartExpressPay();
  }

  private stripeKey(): string {
    try {
      return String(import.meta.env?.VITE_STRIPE_PUBLISHABLE_KEY ?? "").trim();
    } catch {
      return "";
    }
  }

  /** The one-tap Apple Pay / Google Pay button may show for this article here. */
  private expressEligible(): boolean {
    if (!this.article || !this.canPurchase || this.framedPaid) return false;
    return expressPayEligible({
      pageOrigin: window.location.origin,
      checkoutOrigin: getCheckoutBaseUrl(),
      framed: isFramed(),
      onchain: this.isOnchain && Boolean(this.articleContract()),
      price: this.price,
      paysInUsdc: this.paysInUsdc(),
      stripeKey: this.stripeKey(),
    });
  }

  /**
   * On a writer's site (or in a frame) an Apple device gets an Apple Pay
   * button that opens Open Paywall's Apple Pay page.
   */
  private walletHandoffShown(): boolean {
    if (!this.article || !this.canPurchase || this.framedPaid) return false;
    // Same guards as the one-tap button: a card payment that came back (even one
    // that didn't open the article yet) must not be offered a second payment.
    if (this.unlocked || this.fiatSession || this.expressReturnPending || this.expressReturnUnconfirmed) return false;
    const ctx = {
      pageOrigin: window.location.origin,
      checkoutOrigin: getCheckoutBaseUrl(),
      framed: isFramed(),
      onchain: this.isOnchain && Boolean(this.articleContract()),
      price: this.price,
      paysInUsdc: this.paysInUsdc(),
      stripeKey: this.stripeKey(),
    };
    if (!walletHandoffEligible(ctx)) return false;
    let aps: { canMakePayments?: () => boolean } | undefined;
    try {
      aps = (globalThis as { ApplePaySession?: { canMakePayments?: () => boolean } }).ApplePaySession;
    } catch {
      aps = undefined;
    }
    return deviceMayHaveApplePay(aps);
  }

  private renderWalletHandoff(busy: boolean) {
    if (!this.walletHandoffShown()) return nothing;
    return html`
      <div class="mon-express mon-express--handoff">
        <button
          type="button"
          class="mon-applepay-btn"
          ?disabled=${busy}
          aria-label="Unlock with Apple Pay"
          @click=${() => this.openPrivyCheckout("wallet")}
        >
          <svg class="mon-applepay-logo" viewBox="3.25 8.53 17.46 7.41" aria-hidden="true">
            <path fill="currentColor" d="M6.86 8.53c-.3.016-.668.199-.88.456-.191.22-.36.58-.316.918.338.03.675-.169.888-.418.205-.258.345-.603.308-.955zm2.207.42v5.493h.852v-1.877h1.18c1.078 0 1.835-.739 1.835-1.812 0-1.07-.742-1.805-1.808-1.805zm.852.719h.982c.739 0 1.161.396 1.161 1.089 0 .692-.422 1.092-1.164 1.092h-.979zm-3.154.3c-.45.01-.83.28-1.05.28-.235 0-.593-.264-.981-.257a1.446 1.446 0 0 0-1.23.747c-.527.908-.139 2.255.374 2.995.249.366.549.769.944.754.373-.014.52-.242.973-.242.454 0 .586.242.98.235.41-.007.667-.366.915-.733.286-.417.403-.82.41-.841-.007-.008-.79-.308-.797-1.209-.008-.754.615-1.113.644-1.135-.352-.52-.9-.578-1.09-.593a1.123 1.123 0 0 0-.092-.002zm8.204.397c-.99 0-1.606.533-1.652 1.256h.777c.072-.358.369-.586.845-.586.502 0 .803.266.803.711v.309l-1.097.064c-.951.054-1.488.484-1.488 1.184 0 .72.548 1.207 1.332 1.207.526 0 1.032-.281 1.264-.727h.019v.659h.788v-2.76c0-.803-.62-1.317-1.591-1.317zm1.94.072l1.446 4.009c0 .003-.073.24-.073.247-.125.41-.33.571-.711.571-.069 0-.206 0-.267-.015v.666c.06.011.267.019.335.019.83 0 1.226-.312 1.568-1.283l1.5-4.214h-.868l-1.012 3.259h-.015l-1.013-3.26zm-1.167 2.189v.316c0 .521-.45.917-1.024.917-.442 0-.731-.228-.731-.579 0-.342.278-.56.769-.593z" />
          </svg>
        </button>
        <p class="mon-express-hint">${walletHandoffHint(this.expressPriceLabel())}</p>
      </div>
    `;
  }

  private resetExpressPay() {
    this.expressHandle?.destroy();
    this.expressHandle = null;
    this.expressHost?.replaceChildren();
    this.expressFor = "";
    this.expressState = "idle";
    this.expressWallets = null;
    this.expressBusy = false;
  }

  /**
   * Start the wallet button once the article is known to be locked for this
   * reader: a card checkout session is made per page, so wait for access checks.
   */
  private maybeStartExpressPay() {
    // Who is signed in is part of it: the purchase is saved to that email.
    const signedInAs = this.expressEligible() ? loadCardReader()?.email ?? "" : "";
    const key = this.article
      ? `${this.article.id}|${this.price}|${this.articleContract()}|${this.embedSig}|${signedInAs}`
      : "";
    if (this.expressFor && (this.expressFor !== key || this.unlocked)) {
      // Paid or switched article: drop the old button so it can't charge twice.
      if (!this.expressBusy) this.resetExpressPay();
      return;
    }
    if (this.expressState !== "idle") return;
    if (this.signedInCheck || this.unlocked || this.loading || this.fiatSession || this.checkoutOpen || this.expressReturnPending || this.expressReturnUnconfirmed) return;
    if (!this.expressHost?.isConnected || !this.expressEligible() || !this.article) return;
    const article = this.article;
    const host = this.expressHost;
    this.expressFor = key;
    this.expressState = "loading";
    void import("./express-pay.js")
      .then(({ mountExpressPay }) =>
        mountExpressPay(host, {
          stripeKey: this.stripeKey(),
          apiBase: getCheckoutBaseUrl(),
          articleId: article.id,
          title: article.title,
          embedSig: this.embedSig,
          contract: this.articleContract(),
          returnUrl: window.location.href,
          amountCents: expressPayPriceCents(this.price) ?? 0,
          onReady: (wallets) => {
            if (this.expressFor !== key) return;
            this.expressWallets = wallets;
            this.expressState = wallets ? "ready" : "none";
          },
          onBusy: (busy) => {
            this.expressBusy = busy;
          },
          onError: (message) => {
            this.error = message || null;
          },
          onCharged: ({ sessionId, stripeAccount }) => {
            // Held before the unlock is asked for: leaving now must not bring payment back.
            this.savePaidPending(article.id, { sessionId, account: stripeAccount ?? "" });
          },
          onPaidUnconfirmed: ({ sessionId, stripeAccount }) => {
            this.notePaidPending(article.id, sessionId, stripeAccount ?? "", true, false);
            if (this.expressFor !== key) return;
            this.expressHandle = null;
            this.expressState = "none";
          },
          onPaid: ({ sessionToken, email }) => {
            if (this.articleId.trim() !== article.id) {
              // The page moved to another article mid-payment: keep the token for the one paid for.
              this.storeFiatSessionFor(article.id, sessionToken);
              return;
            }
            // The session is paid: drop its button so a failed access check can't offer it again.
            this.resetExpressPay();
            this.expressNote = expressPaidNote(email, signedInAs);
            this.persistFiatSession(sessionToken);
            void this.verifyFiatAccess();
          },
        })
      )
      .then((handle) => {
        if (this.expressFor !== key) {
          handle?.destroy();
          return;
        }
        this.expressHandle = handle;
        if (!handle) this.expressState = "none";
      })
      .catch(() => {
        if (this.expressFor === key) this.expressState = "none";
      });
  }

  private expressPriceLabel(): string {
    const n = Number(this.price);
    return Number.isFinite(n) && n > 0 ? `$${n.toFixed(2)}` : "";
  }

  private renderExpressDebug() {
    let on = false;
    try {
      on = new URLSearchParams(window.location.search).get("pay_debug") === "1";
    } catch {
      on = false;
    }
    if (!on) return nothing;
    const why = this.expressEligible() ? this.expressDebug || this.expressState : "not-eligible";
    return html`<p class="mon-express-hint">One-tap: ${why}</p>`;
  }

  private renderExpressPay() {
    // A charge is waiting: hide the one-tap button. A mounted one stays in the
    // page (only hidden), so its Stripe frame doesn't reload when the hold ends.
    const held = this.expressReturnUnconfirmed;
    if (held && !this.expressHost) return nothing;
    if (!this.expressEligible() || this.expressState === "none") return this.renderExpressDebug();
    if (!this.expressHost) {
      this.expressHost = document.createElement("div");
      this.expressHost.className = "mon-express-host";
      this.expressHost.addEventListener("op-express-note", (e) => {
        this.expressDebug = String((e as CustomEvent).detail ?? "");
      });
    }
    const ready = this.expressState === "ready";
    return html`
      <div
        class="mon-express ${ready ? "mon-express--ready" : ""}"
        style=${held ? "display:none" : ""}
        aria-hidden=${held ? "true" : "false"}
        aria-busy=${this.expressBusy ? "true" : "false"}
      >
        ${this.expressHost}
        ${ready ? html`<p class="mon-express-hint">${expressPayHint(this.expressWallets, this.expressPriceLabel())}</p>` : nothing}
        ${this.renderExpressDebug()}
      </div>
    `;
  }

  /** Ask the chain once per article, wallet and NFT contract. */
  private checkReceiptMintable() {
    const contract = this.nftConfig?.configured ? this.nftConfig.contract : "";
    const account = this.wallet.address || "";
    const slug = this.article?.id || "";
    const key = this.unlocked && contract && account && slug ? `${contract}:${slug}:${account}`.toLowerCase() : "";
    if (key === this.receiptCheckKey) return;
    this.receiptCheckKey = key;
    this.receiptOk = null;
    if (!key) return;
    this.runReceiptCheck(key, contract, slug, account, 0);
  }

  /**
   * A failed chain read is not a "no": keep showing nothing (still checking)
   * and ask again a few times instead of remembering it.
   */
  private runReceiptCheck(key: string, contract: string, slug: string, account: string, attempt: number) {
    void receiptMintable({ contract, slug, account }).then((ok) => {
      if (this.receiptCheckKey !== key) return;
      if (ok !== null) {
        this.receiptOk = ok;
        return;
      }
      const wait = RECEIPT_CHECK_RETRY_MS[attempt];
      if (wait == null) return;
      setTimeout(() => {
        if (this.receiptCheckKey === key) this.runReceiptCheck(key, contract, slug, account, attempt + 1);
      }, wait);
    });
  }

  private slotHtml(name: string): string {
    const el = this.querySelector(`[slot="${name}"]`);
    return el?.innerHTML?.trim() ?? "";
  }

  /**
   * Free preview: HTML string in a text node (hosted /articles) or real nodes
   * (embed slot). Image-only teasers have no textContent, so prefer innerHTML
   * when the slot has element children.
   */
  private slotPreview(name: string): string {
    const el = this.querySelector(`[slot="${name}"]`);
    if (!el) return "";
    const html = el.innerHTML.trim();
    const text = el.textContent?.trim() ?? "";
    if (el.children.length > 0) return html || text;
    return text || html;
  }

  private renderHtmlOrText(content: string, className: string) {
    if (!content) return nothing;
    if (looksLikeHtml(content)) {
      return html`<div class="${className}">${unsafeHTML(sanitizeRichHtml(content))}</div>`;
    }
    return html`<div class="${className} whitespace-pre-wrap">${content}</div>`;
  }

  private renderBody(body: string) {
    return this.renderHtmlOrText(body, "mon-body text-black");
  }

  private entitledBodyText(): string {
    return this.fetchedBody || this.slotHtml("body") || this.article?.body || "";
  }

  private fallbackDownloadHtml(): string {
    const title = this.article?.title || this.articleId || "Article";
    const author = this.article?.author || "Author";
    const body = this.entitledBodyText();
    const esc = (s: string) =>
      String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const bodyHtml = looksLikeHtml(body)
      ? sanitizeRichHtml(body)
      : `<p>${esc(body).replace(/\n\n/g, "</p><p>").replace(/\n/g, "<br>")}</p>`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${esc(title)}</title>
</head>
<body>
  <article>
    <h1>${esc(title)}</h1>
    <p>By ${esc(author)}</p>
    <div>${bodyHtml}</div>
    <footer>Downloaded from Open Paywall. Included with your unlock — no extra charge.</footer>
  </article>
</body>
</html>`;
  }

  private triggerFileDownload(blob: Blob, filename: string) {
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1_000);
  }

  /** Free download after unlock — server-gated; no second charge. */
  private async downloadArticle() {
    if (!this.article || this.downloadBusy) return;
    if (!this.unlocked) {
      this.error = "Unlock this article to download it.";
      return;
    }
    this.downloadBusy = true;
    this.error = null;
    const filename = `${this.article.id.replace(/[^a-zA-Z0-9._-]+/g, "-") || "article"}.html`;
    try {
      const params = new URLSearchParams();
      if (this.fiatSession) params.set("fiat_session", this.fiatSession);
      withConnectedReader(params, this.wallet.address);
      const headers: Record<string, string> = {};
      if (this.wallet.address) {
        const token = await this.ensureReaderSession({ interactive: true });
        if (token) headers[READER_SESSION_HEADER] = token;
        else if (!this.fiatSession) {
          this.error = "Sign the session message to download this article.";
          return;
        }
      }
      const qs = params.toString();
      const url = `${getCheckoutBaseUrl()}/api/articles/${encodeURIComponent(this.article.id)}/download${qs ? `?${qs}` : ""}`;
      const res = await fetch(url, { headers, credentials: "omit" });
      if (res.ok) {
        const blob = await res.blob();
        const header = res.headers.get("content-disposition") || "";
        const named = header.match(/filename="([^"]+)"/)?.[1];
        this.triggerFileDownload(blob, named || filename);
        return;
      }
      // Already entitled in this session (slotted body / indexer lag): export locally.
      const local = this.entitledBodyText();
      if (local) {
        this.triggerFileDownload(
          new Blob([this.fallbackDownloadHtml()], { type: "text/html;charset=utf-8" }),
          filename
        );
        return;
      }
      if (res.status === 401 || res.status === 403 || res.status === 400) {
        throw new Error("Unlock this article to download it.");
      }
      throw new Error("Could not download this article.");
    } catch (e) {
      const local = this.entitledBodyText();
      if (this.unlocked && local) {
        this.triggerFileDownload(
          new Blob([this.fallbackDownloadHtml()], { type: "text/html;charset=utf-8" }),
          filename
        );
        return;
      }
      this.error = e instanceof Error ? e.message : "Could not download this article.";
    } finally {
      this.downloadBusy = false;
    }
  }

  private cryptoUnlockEligibleForReceipt(): boolean {
    if (!this.unlocked) return false;
    if (this.accessReason === "subscription") return false;
    return Boolean(this.wallet.address || this.txHash);
  }

  private async mintReceipt() {
    if (!this.article || this.nftBusy) return;
    const contract = this.nftConfig?.contract;
    const provider = this.walletManager.getProvider();
    const account = this.wallet.address;
    if (!this.nftConfig?.configured || !contract) return;
    if (!provider || !account) {
      this.nftError = "Connect the wallet you unlocked with to mint a receipt.";
      return;
    }
    this.nftBusy = true;
    this.nftError = null;
    try {
      const result = await mintArticleNft({
        provider,
        account: account as Address,
        contract: contract as Address,
        slug: this.article.id,
        role: "receipt",
        apiBase: getCheckoutBaseUrl(),
      });
      this.nftTxHash = result.txHash;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Mint failed.";
      this.nftError = /reject|denied|cancel/i.test(msg) ? "Mint cancelled." : msg;
    } finally {
      this.nftBusy = false;
    }
  }

  /** Connect a wallet for the receipt only. Never starts a purchase. */
  private async connectForReceipt() {
    if (this.nftBusy) return;
    this.nftBusy = true;
    this.nftError = null;
    try {
      if (this.walletConnectProjectId) {
        this.walletManager.setWalletConnectProjectId(this.walletConnectProjectId);
      }
      const s = await this.walletManager.connect();
      this.wallet = s;
      this.bindOnchainProvider();
      await this.walletManager.ensureChain(monadMainnet);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not connect wallet.";
      this.nftError = /reject|denied|cancel/i.test(msg) ? "Connection cancelled." : msg;
    } finally {
      this.nftBusy = false;
    }
  }

  private renderReceiptMint() {
    if (!this.nftConfig?.configured) return nothing;
    if (this.accessReason === "subscription") return nothing;

    if (this.fiatSession && !this.cryptoUnlockEligibleForReceipt()) {
      return html`
        <div class="mon-nft-row">
          <p>${cardUnlockNftCopy()}</p>
        </div>
      `;
    }

    if (!this.cryptoUnlockEligibleForReceipt()) return nothing;

    // The NFT contract would refuse this wallet (for example a signed USDC
    // payment): link the payment instead of a button that can only fail.
    if (this.wallet.address && this.receiptOk !== true && !this.nftTxHash) {
      if (this.receiptOk === null || !this.txHash) return nothing;
      return html`
        <div class="mon-nft-row">
          <a href=${explorerTxUrl(this.txHash)} target="_blank" rel="noopener noreferrer">View payment</a>
        </div>
      `;
    }

    const provider = this.walletManager.getProvider();
    return html`
      <div class="mon-nft-row">
        <p>
          Optional souvenir NFT on Monad. Not required to read. You pay a little MON for gas.
        </p>
        ${this.nftTxHash
          ? html`<p>
              Receipt minted.
              <a href=${explorerTxUrl(this.nftTxHash)} target="_blank" rel="noopener noreferrer">View on MonadVision</a>
            </p>`
          : html`
              <button
                type="button"
                class="mon-btn mon-btn-secondary"
                ?disabled=${this.nftBusy}
                @click=${() =>
                  provider ? this.mintReceipt() : this.connectForReceipt()}
              >
                ${this.nftBusy
                  ? "Minting…"
                  : provider
                    ? "Mint receipt"
                    : "Connect wallet to mint receipt"}
              </button>
            `}
        ${this.nftError ? html`<p>${this.nftError}</p>` : nothing}
      </div>
    `;
  }

  private renderTeaser(teaser: string, className: string) {
    return this.renderHtmlOrText(teaser, className);
  }

  /** Article whose unlock state the fields below describe. */
  private stateArticleId: string | null = null;

  /** A different article starts locked: nothing paid for the last one carries over. */
  private resetArticleState() {
    this.unlocked = false;
    this.fetchedBody = null;
    this.txHash = null;
    this.fiatEntitled = false;
    this.serverEntitledFor = null;
    this.chainReturnVerified = false;
    this.chainReturnFor = null;
    this.deviceOwned = false;
    this.accessReason = null;
    this.fiatSession = null;
    this.fiatDenied = false;
    this.clearLoadingSafetyTimer();
    this.loading = false;
    // The next article may have another writer, with other rules.
    this.canPurchase = true;
    this.planOffered = false;
    this.writerAddress = "";
  }

  /**
   * Contract this article is paid on, exactly as the embed names it. A blank
   * attribute stays off-chain. An attribute that is not an address is never
   * swapped for a default: loadArticle shows an error instead, so a reader
   * cannot pay a contract the writer did not choose.
   */
  private articleContract(): string {
    const raw = this.unlockContract?.trim() ?? "";
    return isUnlockContractAddress(raw) ? raw : "";
  }

  private loadArticle() {
    this.error = null;
    const nextId = this.articleId?.trim() || null;
    if (this.stateArticleId !== null && nextId !== this.stateArticleId) this.resetArticleState();
    this.stateArticleId = nextId;

    if (!this.articleId?.trim()) {
      this.article = null;
      this.error = "Add article-id to the widget tag.";
      return;
    }
    const priceAttr = this.price?.trim() ?? "";
    if (priceAttr && !isPlainAmount(priceAttr)) {
      this.article = null;
      this.error = 'price is not a number like "1.00". Copy the embed code again.';
      return;
    }
    const contractAttr = this.unlockContract?.trim() ?? "";
    if (contractAttr && !isUnlockContractAddress(contractAttr)) {
      this.article = null;
      this.error = "unlock-contract is not a valid address. Copy the embed code again.";
      return;
    }

    const teaser = this.slotPreview("teaser");
    const body = this.slotHtml("body");

    if (!this.title?.trim()) {
      this.article = null;
      this.error = "Add a title=\"...\" on the widget tag.";
      return;
    }
    if (!teaser) {
      this.article = null;
      this.error = 'Add a free preview: <div slot="teaser">...</div>';
      return;
    }
    // Body is now optional — if not provided via slot, it will be fetched after unlock.

    this.article = {
      id: this.articleId.trim(),
      title: this.title.trim(),
      author: (this.author || "Author").trim(),
      teaser,
      body, // may be empty string when body will be fetched after unlock
      priceMon: parseMonAmount(this.price),
      publishedAt: this.published.trim(),
    };
    this.checkPaidReturn();

    // Switch to on-chain service if contract address is provided
    if (this.articleContract()) {
      this.isOnchain = true;
      this.unlockService = new OnchainUnlockService(this.articleContract() as `0x${string}`);
      this.bindOnchainProvider();
    } else {
      this.isOnchain = false;
      this.unlockService = new UnlockService();
    }

    this.checkAccess();

    // Phase 1.3: if we already have a wallet and on-chain mode, verify immediately
    if (this.isOnchain && this.wallet.address) {
      void this.verifyOnchain();
    }

    // Passive on-chain check: if the user has previously authorized this wallet on this domain,
    // detect it silently via eth_accounts (no popup) and verify unlock status automatically.
    // This makes cross-site unlocks (localhost → production, etc.) appear without clicking Connect.
    if (this.isOnchain) {
      this.attemptSilentOnchainCheck();
    }
  }

  /** Attempt to discover an already-authorized account without prompting the user.
   *  Used so that on-chain unlocks done on another domain become visible immediately.
   */
  private attemptSilentOnchainCheck() {
    const eth = (globalThis as { ethereum?: { request: (a: unknown) => Promise<unknown> } }).ethereum;
    if (!eth) return;

    eth.request({ method: "eth_accounts" })
      .then((accounts: unknown) => {
        const list = accounts as string[] | undefined;
        const addr = list?.[0];
        if (!addr) return;
        this.walletManager.observeAccount(eth as Eip1193Provider, addr);
      })
      .catch(() => {
        /* No accounts exposed yet – user has not connected on this origin */
      });
  }

  /** Drop unlock state that belongs to the previous address. */
  private applyWallet(next: WalletState) {
    const prev = this.wallet.address;
    const switched = (prev || "").toLowerCase() !== (next.address || "").toLowerCase();
    if (switched) {
      const kept = stateAfterAccountSwitch(prev, next.address, {
        unlocked: this.unlocked,
        body: this.fetchedBody,
        chainReturnFor: this.chainReturnFor,
        serverEntitledFor: this.serverEntitledFor,
        fiatEntitled: this.fiatEntitled,
        txHash: this.txHash,
        deviceOwned: this.deviceOwned,
      });
      this.unlocked = kept.unlocked;
      this.fetchedBody = kept.body;
      this.chainReturnFor = kept.chainReturnFor;
      this.chainReturnVerified = Boolean(kept.chainReturnFor);
      this.serverEntitledFor = kept.serverEntitledFor;
      this.txHash = kept.txHash;
      if (!kept.unlocked && !this.fiatEntitled) this.accessReason = null;
      const nextNorm = (next.address || "").toLowerCase();
      if ((this.readerSession?.address || "") !== nextNorm) this.readerSession = null;
      if (this.sessionFlight && this.sessionFlight.address !== nextNorm) this.sessionFlight = null;
    }
    this.wallet = next;
  }

  private noteChainReturn(wallet: string) {
    this.chainReturnFor = wallet.trim().toLowerCase();
    this.chainReturnVerified = true;
  }

  /** Follow MetaMask account switches when this page is showing that account. */
  private followInjected(address: string) {
    const eth = (globalThis as { ethereum?: Eip1193Provider }).ethereum;
    if (!eth) return;
    void eth
      .request({ method: "eth_accounts" })
      .then((accounts: unknown) => {
        const active = (accounts as string[] | undefined)?.[0];
        if (!active || active.toLowerCase() !== address.toLowerCase()) return;
        this.walletManager.observeAccount(eth, active);
      })
      .catch(() => {
        /* the extension is not available to this page */
      });
  }

  private browserStorage(): Storage | null {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  }

  /**
   * One wallet signature per address per hour. Stored tokens are reused.
   * Background checks never open a signature prompt; a click or a confirmed
   * unlock can.
   */
  private async ensureReaderSession(opts?: { interactive?: boolean }): Promise<string | null> {
    const address = this.wallet.address?.trim().toLowerCase() || "";
    if (!address) return null;
    // The pass is limited to this article's writer, so a pass stored on this
    // site cannot read other writers' articles.
    // Unknown writer (rare: no publisher on the embed and the plan not loaded yet)
    // falls back to an unscoped pass, as before.
    const writer = this.writerForPlan();
    const scope = /^0x[a-f0-9]{40}$/.test(writer) ? writer : "";
    const now = Math.floor(Date.now() / 1000);
    if (
      this.readerSession &&
      this.readerSession.address === address &&
      this.readerSession.scope === scope &&
      this.readerSession.expiresAt > now + 30
    ) {
      return this.readerSession.token;
    }
    const domain = new URL(getCheckoutBaseUrl()).host;
    const stored = readStoredReaderSession(this.browserStorage(), domain, address, now, scope);
    if (stored?.token) {
      this.readerSession = { token: stored.token, address, expiresAt: stored.expiresAt, scope };
      return stored.token;
    }
    if (!opts?.interactive) return null;
    if (this.sessionFlight?.address === address) return this.sessionFlight.promise;
    const provider =
      this.walletManager.getProvider() ||
      (globalThis as { ethereum?: Eip1193Provider }).ethereum;
    if (!provider) return null;
    const account = address as Address;
    const flight = (async (): Promise<string | null> => {
      try {
        const walletClient = createWalletClient({
          account,
          chain: monadMainnet,
          transport: custom(provider),
        });
        const session = await establishReaderSession({
          address,
          domain,
          sessionUrl: `${getCheckoutBaseUrl()}/api/reader/session`,
          storage: this.browserStorage(),
          scope,
          signMessage: (message) => walletClient.signMessage({ account, message }),
        });
        if (this.wallet.address?.trim().toLowerCase() !== address) return null;
        this.readerSession = {
          token: session.token,
          address: session.address,
          expiresAt: session.expiresAt,
          scope,
        };
        return session.token;
      } catch {
        return null;
      } finally {
        if (this.sessionFlight?.address === address) this.sessionFlight = null;
      }
    })();
    this.sessionFlight = { address, promise: flight };
    return flight;
  }

  private entitlement() {
    return {
      fiatEntitled: this.fiatEntitled,
      serverEntitledFor: this.serverEntitledFor,
      chainReturnVerified: this.chainReturnVerified,
      chainReturnFor: this.chainReturnFor,
      deviceOwned: this.deviceOwned,
    };
  }

  private checkAccess() {
    const local =
      Boolean(this.article?.id && this.wallet.address) &&
      this.unlockService.hasAccess(this.article!.id, this.wallet.address!);
    this.unlocked = unlockedAfterOnchainCheck(local, this.wallet.address, this.entitlement());
  }

  /** Phase 1.3: verify on-chain when a contract address is configured.
   *  Always authoritative: sets unlocked based on chain result (true or false).
   */
  private async verifyOnchain() {
    if (!this.isOnchain || !this.article?.id || !this.wallet.address) {
      this.unlocked = unlockedAfterOnchainCheck(false, this.wallet.address, this.entitlement());
      this.txHash = null;
      if (!this.unlocked) this.fetchedBody = null;
      return;
    }

    const wallet = this.wallet.address;
    const onchain = await this.paidFor(
      this.article.id,
      wallet
    );
    // The wallet may have changed while the chain answered.
    if (this.wallet.address !== wallet) return;

    this.unlocked = unlockedAfterOnchainCheck(onchain, wallet, this.entitlement());
    if (!this.unlocked) this.txHash = null;
    if (onchain) {
      void this.fetchBodyIfNeeded({ interactive: true });
    } else if (!this.unlocked) {
      this.fetchedBody = null;
    }
  }

  /** If the publisher did not provide a slotted body, fetch the real content
   *  from the article-body Edge Function after a successful unlock.
   *  @returns true when body was fetched or already present / slotted.
   */
  private async fetchBodyIfNeeded(opts?: {
    fiatSession?: string;
    maxAttempts?: number;
    interactive?: boolean;
  }): Promise<boolean> {
    if (!this.article) return false;
    if (this.fetchedBody) return true;
    const slottedBody = this.slotHtml("body");
    if (slottedBody) return true; // already have body from the embed — no need to fetch

    const fiatSession = opts?.fiatSession || this.fiatSession;
    const reader = this.wallet.address;
    let sessionToken: string | null = null;
    if (reader) {
      sessionToken = await this.ensureReaderSession(
        opts?.interactive ? { interactive: true } : undefined
      );
    }
    if (!fiatSession && !sessionToken) return false;


    const params = new URLSearchParams({
      article_id: this.article.id,
    });
    if (fiatSession) params.set("fiat_session", fiatSession);
    if (this.articleContract()) {
      params.set("unlock_contract", this.articleContract());
    }
    withConnectedReader(params, reader);
    const sessionHeaders: Record<string, string> = {};
    if (sessionToken) sessionHeaders[READER_SESSION_HEADER] = sessionToken;

    const cdnUrl = `${getCheckoutBaseUrl()}/api/article-body?${params.toString()}`;
    const edgeUrl = `${SUPABASE_FUNCTIONS_URL}/article-body?${params.toString()}`;
    const maxAttempts = Math.max(1, opts?.maxAttempts ?? (fiatSession ? 4 : 10));

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const controller = new AbortController();
        const abortTimer = setTimeout(() => controller.abort(), 8_000);
        let res: Response;
        try {
          res = await fetch(cdnUrl, {
            signal: controller.signal,
            headers: sessionHeaders,
            credentials: "omit",
          });
          if (!res.ok) {
            res = await fetch(edgeUrl, {
              signal: controller.signal,
              credentials: "omit",
              headers: {
                ...sessionHeaders,
                ...supabasePublicHeaders(),
              },
            });
          }
        } finally {
          clearTimeout(abortTimer);
        }

        if (res.ok) {
          const data = (await res.json()) as { body?: string };
          if ((this.wallet.address || "") !== (reader || "")) return false;
          if (data.body) {
            this.fetchedBody = data.body;
          }
          return true;
        }

        if (res.status !== 403) {
          console.warn("[mon-unlock] article-body fetch returned", res.status);
          return false;
        }
      } catch (e) {
        if (attempt === maxAttempts - 1) {
          console.warn("[mon-unlock] failed to fetch body after unlock", e);
          return false;
        }
      }

      const delay = Math.floor(300 * Math.pow(1.5, attempt));
      await new Promise((r) => setTimeout(r, delay));
    }
    console.warn("[mon-unlock] exhausted retries fetching body after unlock");
    return false;
  }

  private writerForPlan(): string {
    const fromAttr = (this.publisher || "").trim().toLowerCase();
    if (/^0x[a-f0-9]{40}$/.test(fromAttr)) return fromAttr;
    return this.writerAddress;
  }

  private async refreshPlanAndAccess() {
    const articleId = this.articleId;
    const writer = this.writerForPlan();
    if (writer) {
      try {
        const res = await fetch(`${getCheckoutBaseUrl()}/api/writers/${writer}/plan`);
        if (res.ok) {
          const data = (await res.json()) as {
            plan?: {
              offered?: boolean;
              monthlyPriceLabel?: string;
              monthlyPriceUsdc?: string;
              allowALaCarte?: boolean;
              publisher?: string;
            };
            subscriptionContract?: string | null;
          };
          if (this.articleId !== articleId) return;
          const plan = data.plan;
          this.planContract = data.subscriptionContract || "";
          this.planOffered = Boolean(plan?.offered);
          this.planLabel = plan?.monthlyPriceLabel || this.subscriptionPrice || "";
          this.planUsdc = plan?.monthlyPriceUsdc || "0";
          this.writerAddress = plan?.publisher || writer;
          if (this.allowALaCarteAttr !== "false" && plan?.allowALaCarte === false) {
            this.canPurchase = false;
          }
        }
      } catch {
        /* plan optional */
      }
    }
    if (this.allowALaCarteAttr === "false") this.canPurchase = false;
    await this.applyServerAccess();
  }

  private async applyServerAccess(opts?: { interactive?: boolean }) {
    if (!this.article?.id) return;
    const articleId = this.article.id;
    const reader = this.wallet.address;
    if (!reader && !this.fiatSession) return;
    let sessionToken: string | null = null;
    if (reader) {
      sessionToken = await this.ensureReaderSession(
        opts?.interactive ? { interactive: true } : undefined
      );
      if ((this.wallet.address || "") !== reader) return;
      if (!sessionToken && !this.fiatSession) return;
    }
    try {
      const params = new URLSearchParams({ article_id: this.article.id });
      if (this.fiatSession) params.set("fiat_session", this.fiatSession);
      withConnectedReader(params, reader);
      const headers: Record<string, string> = {};
      if (sessionToken) headers[READER_SESSION_HEADER] = sessionToken;
      const res = await fetch(`${getCheckoutBaseUrl()}/api/access?${params}`, {
        headers,
        credentials: "omit",
      });
      if (!res.ok) return;
      if ((this.wallet.address || "") !== (reader || "") || this.article?.id !== articleId) return;
      const data = (await res.json()) as {
        allowed?: boolean;
        reason?: "purchase" | "subscription" | "locked" | "subscribe_only";
        canPurchase?: boolean;
        writer?: string;
        plan?: { offered?: boolean; monthlyPriceLabel?: string; monthlyPriceUsdc?: string };
      };
      this.accessReason = data.reason || null;
      if (typeof data.canPurchase === "boolean") this.canPurchase = data.canPurchase;
      if (data.writer) this.writerAddress = data.writer;
      if (data.plan) {
        this.planOffered = Boolean(data.plan.offered);
        this.planLabel = data.plan.monthlyPriceLabel || this.planLabel;
        this.planUsdc = data.plan.monthlyPriceUsdc || this.planUsdc;
      }
      if (data.allowed) {
        if (reader) this.serverEntitledFor = reader.toLowerCase();
        else this.fiatEntitled = true;
        this.unlocked = true;
        void this.fetchBodyIfNeeded();
      } else if (this.accessReason === "locked" || this.accessReason === "subscribe_only") {
        // Server says no live sub and no purchase — do not keep a stale unlocked view.
        this.serverEntitledFor = null;
        const still = unlockedAfterOnchainCheck(false, this.wallet.address, this.entitlement());
        if (!still) {
          this.unlocked = false;
          this.fetchedBody = null;
          this.chainReturnFor = null;
          this.chainReturnVerified = false;
        }
      }
    } catch {
      /* keep local/on-chain result */
    }
  }

  /** This page is Open Paywall itself, where the email sign-in can run. */
  private onOwnSite(): boolean {
    return !isFramed() && window.location.origin === new URL(getCheckoutBaseUrl()).origin;
  }

  private subscribePageUrl(): string {
    const url = new URL(hostedArticleUrl(getCheckoutBaseUrl(), this.article?.id || ""));
    url.searchParams.set(SUBSCRIBE_PARAM, "1");
    return url.toString();
  }

  /**
   * The wallet that subscribes, asking the reader for one when none is connected.
   * Null when they closed the prompt, or when that wallet already opens this
   * article: someone who can read it must not be charged for it here.
   */
  private async readerForSubscription(how: "email" | "wallet"): Promise<string | null> {
    if (this.wallet.address) return this.wallet.address;
    if (how === "email") {
      const signedIn = await this.signInByEmail("Sign in to subscribe");
      if (!signedIn) return null;
      this.walletManager.observeAccount(signedIn.provider, signedIn.address);
    } else {
      if (this.walletConnectProjectId) {
        this.walletManager.setWalletConnectProjectId(this.walletConnectProjectId);
      }
      await this.walletManager.connect();
    }
    const token = await this.ensureReaderSession({ interactive: true });
    if (!token) throw new Error("Sign the session message to subscribe.");
    await this.applyServerAccess();
    return this.unlocked ? null : this.wallet.address;
  }

  /** The same email sign-in Follow uses. Null when the reader closed it. */
  private async signInByEmail(title: string): Promise<{ address: string; provider: Eip1193Provider } | null> {
    type SignIn = {
      connectFollowerWallet?: (opts: { title: string }) => Promise<{ address: string; provider: Eip1193Provider }>;
    };
    const api = () => (window as Window & { OpenPaywallFollowSignIn?: SignIn }).OpenPaywallFollowSignIn;
    if (!api()) {
      const url = new URL("/follow-signin.js", window.location.origin).href;
      await import(/* @vite-ignore */ url).catch(() => undefined);
    }
    const open = api()?.connectFollowerWallet;
    if (!open) throw new Error("Sign-in couldn't load. Check your connection and try again.");
    try {
      return await open({ title });
    } catch (e) {
      if ((e as { code?: string } | null)?.code === "signin_cancelled") return null;
      throw e;
    }
  }

  private async subscribeWithCard() {
    const writer = this.writerForPlan();
    if (!writer) {
      this.error = "This writer has no subscription plan yet.";
      return;
    }
    if (!this.wallet.address && !this.onOwnSite()) {
      // Email sign-in only runs on Open Paywall, so subscribe on this article's page there.
      window.open(this.subscribePageUrl(), "_blank", "noopener");
      return;
    }
    this.subscriptionBusy = true;
    this.error = null;
    try {
      const reader = await this.readerForSubscription("email");
      if (!reader) return;
      const token = await this.ensureReaderSession({ interactive: true });
      if (!token) throw new Error("Sign the session message to subscribe.");
      // Stripe's success/cancel URLs must be this site. A publisher page here
      // is an open redirect after checkout; the webhook still records the sub.
      const checkoutBase = getCheckoutBaseUrl();
      const cancelUrl = this.subscribePageUrl();
      const successUrl = new URL(cancelUrl);
      successUrl.searchParams.set(SUBSCRIBED_PARAM, "ok");
      const res = await fetch(`${checkoutBase}/api/subscriptions/stripe/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json", [READER_SESSION_HEADER]: token },
        body: JSON.stringify({
          reader,
          writer,
          successUrl: successUrl.toString(),
          cancelUrl,
        }),
      });
      const data = (await res.json()) as { url?: string; error?: string };
      if (data.error === "already_subscribed") {
        throw new Error("You already have a subscription to this writer. Check it in your account.");
      }
      if (!res.ok || !data.url) throw new Error(data.error || "Could not start subscription.");
      window.location.assign(data.url);
    } catch (e) {
      this.error = e instanceof Error ? e.message : "Could not start card subscription.";
    } finally {
      this.subscriptionBusy = false;
    }
  }

  /** A subscriber's way back in: sign in with the account that subscribed. */
  private async signInAsSubscriber() {
    if (!this.onOwnSite()) {
      window.open(this.subscribePageUrl(), "_blank", "noopener");
      return;
    }
    this.subscriptionBusy = true;
    this.error = null;
    try {
      // Even with a wallet connected: it may not be the account that subscribed.
      const signedIn = await this.signInByEmail("Sign in to read");
      if (!signedIn) return;
      this.walletManager.observeAccount(signedIn.provider, signedIn.address);
      const token = await this.ensureReaderSession({ interactive: true });
      if (!token) throw new Error("Sign the session message to read this article.");
      // A new card subscription is recorded a few seconds after checkout.
      const tries = this.justSubscribed ? 8 : 1;
      for (let i = 0; i < tries && !this.unlocked; i++) {
        if (i) await new Promise((resolve) => setTimeout(resolve, 2000));
        await this.applyServerAccess();
      }
      if (this.unlocked) return;
      throw new Error(
        this.justSubscribed
          ? "Your subscription isn't showing yet. Wait a minute, then tap Sign in to read again."
          : "This account has no active subscription to this writer. If you used another one, sign out on the Account page first."
      );
    } catch (e) {
      this.error = e instanceof Error ? e.message : "Could not sign in.";
    } finally {
      this.subscriptionBusy = false;
    }
  }

  private pendingSubKey(reader: string, writer: string) {
    return `mon-pending-sub:${reader.toLowerCase()}:${writer.toLowerCase()}`;
  }

  private readPendingSub(key: string): `0x${string}` | null {
    try {
      const v = typeof localStorage === "undefined" ? null : localStorage.getItem(key);
      return v && /^0x[0-9a-fA-F]{64}$/.test(v) ? (v as `0x${string}`) : null;
    } catch {
      return null;
    }
  }

  private writePendingSub(key: string, txHash: string | null) {
    try {
      if (typeof localStorage === "undefined") return;
      if (txHash) localStorage.setItem(key, txHash);
      else localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }

  /**
   * USDC subscription. The session signature comes first, so a refused
   * signature never leaves a payment that cannot be recorded. A paid but
   * unconfirmed transaction is kept and confirmed on the next try, never paid twice.
   */
  private async subscribeWithUsdc() {
    const writer = this.writerForPlan();
    if (!writer) {
      this.error = "This writer has no subscription plan yet.";
      return;
    }
    this.subscriptionBusy = true;
    this.error = null;
    try {
      await this.assertPaymentSite(writer);
      const reader = await this.readerForSubscription("wallet");
      if (!reader) return;
      const price = this.planUsdc && /^\d+$/.test(this.planUsdc) ? BigInt(this.planUsdc) : 0n;
      this.bindOnchainProvider();
      await this.walletManager.ensureChain(monadMainnet);
      const provider = this.walletManager.getProvider();
      if (!provider) throw new Error("No wallet provider.");

      const token = await this.ensureReaderSession({ interactive: true });
      if (!token) throw new Error("Sign the session message to subscribe.");

      const pendingKey = this.pendingSubKey(reader, writer);
      let txHash = this.readPendingSub(pendingKey);
      if (!txHash) {
        if (!this.planOffered || price <= 0n) {
          throw new Error("This writer has no subscription plan yet.");
        }
        const contract = await subscriptionContractFor({
          contract: resolveSubscriptionContract(this.planContract),
          writer: writer as Address,
          priceUsdc: price,
        });
        txHash = contract
          ? await subscribeOnchain({
              provider,
              contract,
              reader: reader as Address,
              writer: writer as Address,
              priceUsdc: price,
            })
          : await transferUsdcToWriter({
              provider,
              reader: reader as Address,
              writer: writer as Address,
              priceUsdc: price,
            });
        this.writePendingSub(pendingKey, txHash);
      }

      const confirm = await fetch(`${getCheckoutBaseUrl()}/api/subscriptions/crypto/confirm`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [READER_SESSION_HEADER]: token,
        },
        body: JSON.stringify({ writer, txHash }),
      });
      const body = (await confirm.json().catch(() => ({}))) as { error?: string };
      if (!confirm.ok) {
        // These can never confirm, so drop the saved hash. Anything else (not
        // indexed yet, RPC or server errors) is retried with the same payment.
        if (isFinalSubscriptionRejection(body.error)) {
          this.writePendingSub(pendingKey, null);
          throw new Error(`Subscription payment was rejected (${body.error}).`);
        }
        throw new Error(
          "Subscription payment was not recorded yet. Tap Subscribe again to retry without paying twice."
        );
      }
      this.writePendingSub(pendingKey, null);
      await this.applyServerAccess();
    } catch (e) {
      this.error = e instanceof Error ? e.message : "USDC subscribe failed.";
    } finally {
      this.subscriptionBusy = false;
    }
  }

  private renderSubscribeActions() {
    if (!this.planOffered && !this.subscriptionPrice) return nothing;
    const label = this.planLabel || (this.subscriptionPrice ? `$${this.subscriptionPrice}/mo` : "Subscribe");
    // Inside another site's frame there is no wallet to subscribe with and
    // card checkout can't load, so subscribing opens the article page here.
    if (isFramed() && this.article) {
      return html`
        <a class="mon-pay-link mon-sub-link" href=${this.subscribePageUrl()} target="_blank" rel="noopener">
          ${this.canPurchase ? "Or subscribe" : "Subscribe"} · ${label}
        </a>
      `;
    }
    // A buyable article keeps the paywall about the one purchase; the plan is
    // one quiet line that opens the subscribe choices.
    if (this.canPurchase && !this.subscribeOpen) {
      return html`
        <button
          type="button"
          class="mon-pay-link mon-sub-link"
          ?disabled=${this.subscriptionBusy || this.loading}
          @click=${() => {
            this.subscribeOpen = true;
          }}
        >
          Or subscribe · ${label}
        </button>
      `;
    }
    if (this.justSubscribed) {
      return html`
        <div class="mon-sub-actions" style="margin-top:0.75rem;">
          <p class="text-sm font-medium text-stone-800 dark:text-stone-200" style="margin:0 0 0.5rem;">
            You're subscribed. Sign in with the same account to read.
          </p>
          <button
            type="button"
            class="mon-btn mon-btn-primary"
            ?disabled=${this.subscriptionBusy || this.loading}
            @click=${() => this.signInAsSubscriber()}
          >
            ${this.subscriptionBusy ? "Checking…" : "Sign in to read"}
          </button>
        </div>
      `;
    }
    return html`
      <div class="mon-sub-actions" style="margin-top:0.75rem;">
        <p class="text-sm font-medium text-stone-800 dark:text-stone-200" style="margin:0 0 0.5rem;">
          Subscribe to this writer · ${label}
        </p>
        <div class="mon-unlock-actions">
          <button
            type="button"
            class="mon-btn mon-btn-primary"
            ?disabled=${this.subscriptionBusy || this.loading}
            @click=${() => this.subscribeWithCard()}
          >
            ${this.subscriptionBusy ? "Working…" : "Subscribe with card"}
          </button>
          <button
            type="button"
            class="mon-btn mon-btn-secondary"
            ?disabled=${this.subscriptionBusy || this.loading}
            @click=${() => this.subscribeWithUsdc()}
          >
            Subscribe with USDC
          </button>
        </div>
        <button
          type="button"
          class="mon-pay-link"
          ?disabled=${this.subscriptionBusy || this.loading}
          @click=${() => this.signInAsSubscriber()}
        >
          Already subscribed? Sign in
        </button>
      </div>
    `;
  }

  private emit(name: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private isMobileViewport(): boolean {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent;
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
    // iPadOS 13+ often reports as Macintosh.
    if (navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua)) return true;
    if (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches) {
      return true;
    }
    return false;
  }

  private closeCheckoutUi() {
    this.stopPopupWatch();
    this.checkoutOpen = false;
    // A framed embed's "checkout is open in a new tab" note ends with checkout.
    this.framedCheckoutStarted = false;
    this.framedCheckoutUrl = null;
    if (this.checkoutPopup && !this.checkoutPopup.closed) {
      try {
        this.checkoutPopup.close();
      } catch {
        /* ignore */
      }
    }
    this.checkoutPopup = null;
  }

  private async handleCheckoutMessage(event: MessageEvent) {
    if (isCheckoutPaidPendingNotice(event.data)) {
      if (!this.article || event.data.articleId !== this.article.id) return;
      try {
        if (event.origin !== new URL(getCheckoutBaseUrl()).origin) return;
      } catch {
        return;
      }
      // Charged in the checkout tab, not unlocked yet: no "checkout is open" note or link either.
      this.framedCheckoutUrl = null;
      this.framedCheckoutStarted = false;
      const paid = event.data.paidSession ?? "";
      if (paid.startsWith("cs_")) {
        this.notePaidPending(this.article.id, paid, event.data.paidAccount ?? "", true, !event.data.paidWait, false, event.data.paidAt);
        return;
      }
      if (event.data.paidPending) {
        // No session id (this frame's origin wasn't checked): the checkout tab keeps checking.
        this.saveHeld(this.article.id, holdStart(event.data.paidAt) ?? Date.now());
        this.showPaidPending();
      }
      return;
    }
    if (isCheckoutPaidNotice(event.data)) {
      if (!this.article || event.data.articleId !== this.article.id) return;
      try {
        if (event.origin !== new URL(getCheckoutBaseUrl()).origin) return;
      } catch {
        return;
      }
      this.framedPaid = true;
      this.framedCheckoutUrl = null;
      // Unlocked after all: no "payment went through, didn't open" hold any more.
      if (this.expressReturnUnconfirmed || this.readPaidPending(this.article.id)) this.dropPaidPending(this.article.id);
      return;
    }
    if (!isCheckoutMessage(event.data)) return;
    if (!this.article) return;

    // Only accept messages for this article.
    if (event.data.articleId !== this.article.id) return;

    // Origin must match our checkout host.
    let expectedOrigin: string;
    try {
      expectedOrigin = new URL(buildCheckoutUrl({
        articleId: this.article.id,
        title: this.article.title,
        price: this.price,
        contract: this.articleContract(),
        embedSig: this.embedSig,
        parentOrigin: window.location.origin,
        paymentAsset: resolvePaymentAsset({
          explicit: this.paymentAsset,
          contract: this.articleContract(),
        }),
      })).origin;
    } catch {
      return;
    }
    if (event.origin !== expectedOrigin) return;

    if (event.data.type === "mon:checkout-closed") {
      this.closeCheckoutUi();
      const paid = event.data.paidSession ?? "";
      if (event.data.reason === "paid_unconfirmed" && paid.startsWith("cs_")) {
        // Charged already: stop offering payment; keep checking.
        this.notePaidPending(this.article.id, paid, event.data.paidAccount ?? "", true, !event.data.paidWait, false, event.data.paidAt);
      }
      return;
    }

    // mon:unlocked — fiat session or on-chain wallet.
    this.closeCheckoutUi();
    this.loading = true;
    this.error = null;
    this.armLoadingSafetyTimer("Unlock is taking too long. Pull to refresh and try again.");
    try {
      if (event.data.fiatSession) {
        this.persistFiatSession(event.data.fiatSession);
        const ok = await this.confirmFiatSession(event.data.fiatSession);
        if (!ok) {
          this.error = "Payment received, but article is not available yet. Try again in a moment.";
          this.unlocked = false;
          return;
        }
        this.unlocked = true;
        this.emit("mon:unlocked", {
          article: this.article,
          record: {
            articleId: this.article.id,
            wallet: null,
            unlockedAt: Date.now(),
            mode: "fiat" as const,
            fiatSession: event.data.fiatSession,
          },
        });
        return;
      }

      const address = event.data.address;
      if (!address) {
        this.error = "Unlock message missing wallet or session.";
        return;
      }
      if ((this.wallet.address || "").toLowerCase() !== address.toLowerCase()) {
        this.applyWallet({ connected: true, address });
      }
      this.noteChainReturn(address);
      this.wallet = { connected: true, address };
      this.followInjected(address);
      if (event.data.txHash) this.txHash = event.data.txHash;

      if (this.isOnchain) {
        const ok = await this.paidFor(
          this.article.id,
          address
        );
        if (!ok) {
          this.error =
            "Payment received, but unlock is not visible yet. Tap Continue again in a moment.";
          this.unlocked = false;
          return;
        }
        this.unlocked = true;
        const handoff = typeof event.data.body === "string" ? event.data.body : "";
        if (handoff && !this.slotHtml("body") && !this.fetchedBody) {
          // The checkout popup loaded the paid body with a wallet this page
          // cannot sign with (Privy). The chain has just confirmed this wallet
          // unlocked the article, so show it. Rendering still sanitizes it.
          this.fetchedBody = handoff;
        } else {
          await this.fetchBodyIfNeeded({ interactive: true });
        }
        this.rememberThisPurchase(address);
      } else {
        this.unlocked = true;
      }
      this.emit("mon:unlocked", {
        article: this.article,
        record: {
          articleId: this.article.id,
          wallet: address,
          unlockedAt: Date.now(),
          mode: "onchain" as const,
          txHash: event.data.txHash,
        },
      });
    } catch (e) {
      this.error = e instanceof Error ? e.message : "Could not confirm unlock.";
    } finally {
      this.clearLoadingSafetyTimer();
      this.loading = false;
    }
  }

  private openPrivyCheckout(pay?: CheckoutPay) {
    if (!this.article) return;
    if (!this.isOnchain || !this.articleContract()) {
      // Demo mode: fall back to existing connect flow.
      void this.connect();
      return;
    }

    this.error = null;
    this.framedSignin = pay === "bought";
    if (isFramed() && !this.inOwnEmbedFrame()) {
      this.openFramedCheckout(pay);
      return;
    }
    const url = buildCheckoutUrl({
      articleId: this.article.id,
      title: this.article.title,
      price: this.price,
      contract: this.articleContract(),
      embedSig: this.embedSig,
      parentOrigin: window.location.origin,
      returnUrl: window.location.href,
      paymentAsset: resolvePaymentAsset({
        explicit: this.paymentAsset,
        contract: this.articleContract(),
      }),
      ...(pay ? { pay } : {}),
      ...this.paidPendingParams(),
    });

    // Same-tab checkout must say so: any window.opener then belongs to an
    // earlier page, so checkout has to come back here instead of messaging it.
    const sameTabUrl = (() => {
      const u = new URL(url);
      u.searchParams.set(SAME_TAB_PARAM, "same");
      return u.toString();
    })();

    // Open Paywall's own embed page inside a writer's site: checkout can't
    // load in the frame, so it opens in a new tab on phones too and reports
    // back to this frame, which then shows the article.
    if (isFramed()) {
      this.openOwnEmbedCheckout(url);
      return;
    }

    // Mobile: same-tab navigation so Apple Pay can return to the article reliably.
    // Desktop: popup when allowed; fall back to same-tab if blocked.
    if (this.isMobileViewport()) {
      this.checkoutOpen = true;
      window.location.assign(sameTabUrl);
      return;
    }

    this.checkoutOpen = true;
    const popup = window.open(
      url,
      "mon-unlock-checkout",
      "popup=yes,width=420,height=720,noopener=no"
    );
    if (!popup) {
      window.location.assign(sameTabUrl);
      return;
    }
    this.checkoutPopup = popup;
    this.watchCheckoutPopup(popup);
  }

  /** A window closed with its own X sends nothing: turn the pay buttons back on. */
  private watchCheckoutPopup(popup: Window) {
    this.stopPopupWatch();
    let seenClosed = false;
    this.popupWatch = setInterval(() => {
      if (this.checkoutPopup !== popup) {
        this.stopPopupWatch();
        return;
      }
      if (!popup.closed) return;
      // One more round, so a last "unlocked" message is handled first.
      if (!seenClosed) {
        seenClosed = true;
        return;
      }
      this.closeCheckoutUi();
    }, 500);
  }

  private stopPopupWatch() {
    if (this.popupWatch != null) clearInterval(this.popupWatch);
    this.popupWatch = null;
  }

  /**
   * This page is Open Paywall's own embed page (/embed/<slug>) shown in a
   * frame. Only the writer's verified sites may frame it, so checkout treats
   * it like an Open Paywall page and hands the result back here.
   */
  private inOwnEmbedFrame(): boolean {
    try {
      return window.location.origin === new URL(getCheckoutBaseUrl()).origin;
    } catch {
      return false;
    }
  }

  private openOwnEmbedCheckout(url: string) {
    if (!this.article) return;
    const checkout = new URL(url);
    // After paying, a tab the browser won't close goes to the article page.
    checkout.searchParams.set("returnUrl", hostedArticleUrl(getCheckoutBaseUrl(), this.article.id));
    const target = checkout.toString();
    let tab: Window | null = null;
    try {
      tab = window.open(target, "_blank");
    } catch {
      tab = null;
    }
    this.framedCheckoutStarted = true;
    this.framedCheckoutUrl = tab ? null : target;
    this.checkoutPopup = tab;
  }

  /**
   * Inside another site's frame (for example a Wix page) checkout can't load
   * in the frame, so it opens in a new tab and finishes on the article's page
   * on Open Paywall. Runs straight from the tap so phones allow the tab.
   */
  private openFramedCheckout(pay?: CheckoutPay) {
    if (!this.article) return;
    const base = getCheckoutBaseUrl();
    const hosted = hostedArticleUrl(base, this.article.id);
    const parent = framedParentOrigin({
      ancestorOrigins: (window.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins ?? null,
      referrer: document.referrer,
      selfOrigin: window.location.origin,
    });
    const url = parent
      ? buildCheckoutUrl(
          {
            articleId: this.article.id,
            title: this.article.title,
            price: this.price,
            contract: this.articleContract(),
            embedSig: this.embedSig,
            parentOrigin: parent,
            returnUrl: hosted,
            frameOrigin: frameOriginParam(window.location.origin),
            paymentAsset: resolvePaymentAsset({
              explicit: this.paymentAsset,
              contract: this.articleContract(),
            }),
            ...(pay ? { pay } : {}),
            ...this.paidPendingParams(),
          },
          base
        )
      : hosted;
    let tab: Window | null = null;
    try {
      tab = window.open(url, "_blank");
    } catch {
      tab = null;
    }
    this.framedCheckoutStarted = true;
    this.framedCheckoutUrl = tab ? null : url;
  }

  private renderFramedCheckoutNote() {
    if (!this.article || !this.framedCheckoutStarted) return nothing;
    const hosted = hostedArticleUrl(getCheckoutBaseUrl(), this.article.id);
    // Our own embed page keeps the link to checkout so the article opens here after paying.
    const own = this.inOwnEmbedFrame();
    if (this.framedCheckoutUrl) {
      return html`
        <div class="mon-framed-note" role="status">
          <p>Your browser didn't open ${this.framedSignin ? "sign-in" : "checkout"}. Tap below to open it.</p>
          <a class="mon-btn mon-btn-primary mon-framed-btn" href=${this.framedCheckoutUrl} target="_blank" rel=${own ? "opener" : "noopener"}>
            ${this.framedSignin ? "Open sign-in" : "Open checkout"}
          </a>
        </div>
      `;
    }
    return html`
      <div class="mon-framed-note" role="status">
        <p>
          ${this.framedSignin
            ? `Sign-in is open in a new tab. The article opens ${own ? "here" : "there"} after you sign in.`
            : own
            ? "Checkout is open in a new tab. After you pay, the article opens here."
            : "Checkout is open in a new tab. The article opens there after you pay."}
        </p>
        <a class="mon-framed-link" href=${hosted} target="_blank" rel="noopener">Paid already? Read it here</a>
      </div>
    `;
  }

  private renderFramedPaid() {
    if (!this.article) return nothing;
    const hosted = hostedArticleUrl(getCheckoutBaseUrl(), this.article.id);
    return html`
      <div class="mon-unlock-actions">
        <p class="mon-pay-price">Unlocked</p>
        <a class="mon-btn mon-btn-primary mon-framed-btn" href=${hosted} target="_blank" rel="noopener">
          Unlocked, tap to read
        </a>
      </div>
    `;
  }

  /** Small link for a reader who paid by card or Apple Pay on another device. */
  private renderAlreadyBought(busy: boolean) {
    return html`
      <button type="button" class="mon-pay-link mon-bought-link" ?disabled=${busy} @click=${() => this.openPrivyCheckout("bought")}>
        Already bought this? Sign in
      </button>
    `;
  }

  private startMetaMaskPath() {
    const inWalletBrowser = hasReliableInjectedProvider();
    if (this.isMobileViewport() && !inWalletBrowser) {
      this.showMetaMaskHelp = true;
      return;
    }
    this.showMetaMaskHelp = false;
    void this.connect();
  }

  private priceDisplay(): { amount: string; unit: string; label: string } {
    const asset = resolvePaymentAsset({
      explicit: this.paymentAsset,
      contract: this.articleContract(),
    });
    const amount =
      asset === "usdc"
        ? usdAmountText(this.price)
        : this.article
          ? formatMon(this.article.priceMon)
          : this.price;
    const unit = asset === "usdc" ? "USDC" : "MON";
    return { amount, unit, label: `${amount} ${unit}` };
  }

  /** Card checkout is offered only from the card minimum. USDC prices are dollars; MON is checked in checkout. */
  private cardOfferedForPrice(): boolean {
    const { unit } = this.priceDisplay();
    if (unit !== "USDC") return true;
    const cents = Math.round(Number(this.price) * 100);
    return Number.isFinite(cents) && cardAvailableFor(cents);
  }

  private renderUnlockActions() {
    const onchain = this.isOnchain;
    const { label: priceLabel } = this.priceDisplay();

    // Demo mode: single connect button (simulated unlock).
    if (!onchain) {
      return html`
        ${this.canPurchase
          ? html`
              <button
                class="mon-btn mon-btn-primary"
                ?disabled=${this.loading}
                @click=${() => this.connect()}
              >
                ${this.loading ? "Connecting…" : "Connect wallet to unlock"}
              </button>
            `
          : nothing}
        ${this.renderSubscribeActions()}
      `;
    }

    if (this.framedPaid) return this.renderFramedPaid();
    // A new subscriber only has to sign in. Don't offer the same article for sale.
    if (this.justSubscribed) return this.renderSubscribeActions();
    // Paid by card, but the article didn't load: try that again, never sell it again.
    if (this.fiatSession && !this.loading) {
      return html`
        <div class="mon-unlock-actions">
          <button type="button" class="mon-btn mon-btn-primary" @click=${() => this.verifyFiatAccess()}>Try again</button>
        </div>
      `;
    }
    const framed = isFramed();
    const { unit } = this.priceDisplay();
    const busy = this.loading || this.checkoutOpen || this.expressBusy;
    const cardOk = this.cardOfferedForPrice();
    // Right under the Apple Pay button when there is one, else with the small links below.
    const applePayShown = this.walletHandoffShown() || (this.expressState === "ready" && !this.expressReturnUnconfirmed);
    return html`
      <div class="mon-unlock-actions">
        ${this.canPurchase
          ? html`
              <p class="mon-pay-price">
                ${this.checkoutOpen ? "Checkout open…" : this.loading ? "Unlocking…" : `Unlock for ${unit === "USDC" && Number.isFinite(Number(this.price)) ? `$${Number(this.price).toFixed(2)}` : priceLabel}`}
              </p>
              ${this.renderExpressPay()}
              ${this.renderWalletHandoff(busy)}
              ${cardOk && applePayShown ? this.renderAlreadyBought(busy) : nothing}
              <div class="mon-pay-grid ${cardOk ? "" : "mon-pay-grid--one"} ${this.expressState === "ready" || this.walletHandoffShown() ? "mon-pay-grid--compact" : ""}">
                ${cardOk
                  ? html`
                      <button
                        type="button"
                        class="mon-pay-btn mon-pay-btn--card"
                        ?disabled=${busy}
                        aria-label="Pay by card or Apple Pay"
                        @click=${() => this.openPrivyCheckout("card")}
                      >
                        <svg class="mon-pay-icon" viewBox="0 0 24 24" aria-hidden="true">
                          <rect x="2.5" y="5" width="19" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6" />
                          <path d="M2.5 9.5h19" stroke="currentColor" stroke-width="1.6" />
                          <path d="M6 15h4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                        </svg>
                        <svg class="mon-pay-icon mon-pay-icon--apple" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="currentColor"
                            d="M16.4 12.6c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9-.7 0-1.8-.8-3-.8-1.5 0-3 .9-3.8 2.3-1.6 2.8-.4 7 1.2 9.3.8 1.1 1.7 2.4 2.9 2.3 1.2 0 1.6-.7 3-.7s1.8.7 3 .7c1.3 0 2.1-1.1 2.8-2.3.9-1.3 1.3-2.6 1.3-2.6s-2.5-1-2.5-3.8zM14.1 5.8c.6-.8 1.1-1.8 1-2.8-.9 0-2 .6-2.6 1.4-.6.7-1.1 1.7-1 2.7 1 .1 2-.5 2.6-1.3z"
                          />
                        </svg>
                        <span>Card</span>
                      </button>
                    `
                  : nothing}
                <button
                  type="button"
                  class="mon-pay-btn mon-pay-btn--crypto"
                  ?disabled=${busy}
                  aria-label=${`Pay with ${unit}`}
                  @click=${() => this.openPrivyCheckout("crypto")}
                >
                  <svg class="mon-pay-icon mon-pay-icon--coin" viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="12" r="11" fill="#2775ca" />
                    <circle cx="12" cy="12" r="8.2" fill="none" stroke="#fff" stroke-width="1.1" opacity="0.9" />
                    <path
                      d="M12 6.5v11M14.6 9.2c-.4-.8-1.4-1.3-2.6-1.3-1.5 0-2.6.8-2.6 1.9 0 2.6 5.4 1.3 5.4 4.2 0 1.1-1.2 2-2.8 2-1.3 0-2.4-.6-2.8-1.5"
                      fill="none"
                      stroke="#fff"
                      stroke-width="1.6"
                      stroke-linecap="round"
                    />
                  </svg>
                  <span>${unit}</span>
                </button>
              </div>
              ${!cardOk && unit === "USDC"
                ? html`<p class="mon-express-hint">Apple Pay and card start at ${cardMinimumLabel()}. This article is USDC only.</p>`
                : nothing}
              ${cardOk && !applePayShown ? this.renderAlreadyBought(busy) : nothing}
              ${framed
                ? this.renderFramedCheckoutNote()
                : this.expressReturnUnconfirmed
                  ? nothing
                  : html`
                    <button
                      type="button"
                      class="mon-pay-link"
                      ?disabled=${busy}
                      @click=${() => this.startMetaMaskPath()}
                    >
                      Have MetaMask? Pay from your wallet
                    </button>
                  `}
            `
          : nothing}

        ${this.showMetaMaskHelp
          ? html`
              <div class="mon-metamask-hint mt-3">
                <p class="text-sm font-medium text-stone-800 dark:text-stone-200">
                  Open this page in MetaMask
                </p>
                <p class="mt-1 text-xs text-stone-600 dark:text-stone-400">
                  On mobile, MetaMask works best inside its browser. Copy the link, then paste it in
                  MetaMask → Browser.
                </p>
                <ol class="mon-metamask-steps">
                  <li>Copy page link</li>
                  <li>Open MetaMask → Browser</li>
                  <li>Paste the link and load this page</li>
                  <li>Tap Have MetaMask? again</li>
                </ol>
                <button
                  type="button"
                  class="mon-btn mon-btn-primary"
                  @click=${() => this.copyPageUrl()}
                >
                  ${this.urlCopied ? "Link copied!" : "Copy page link"}
                </button>
              </div>
            `
          : nothing}
      </div>
      ${this.renderSubscribeActions()}
    `;
  }

  private async copyPageUrl(): Promise<void> {
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    this.urlCopied = true;
    window.setTimeout(() => {
      this.urlCopied = false;
    }, 2500);
  }

  private bindOnchainProvider() {
    if (!this.isOnchain) return;
    const provider = this.walletManager.getProvider();
    if (provider) {
      (this.unlockService as OnchainUnlockService).setProvider(provider);
    }
  }

  private paysInUsdc(): boolean {
    return (
      resolvePaymentAsset({ explicit: this.paymentAsset, contract: this.articleContract() }) ===
      "usdc"
    );
  }

  /**
   * True when this wallet bought the article: on the unlock contract, or (for
   * USDC) as a signed payment the server recorded. A signed payment moves USDC
   * straight to the writer, so the unlock contract never sees it.
   */
  private async paidFor(articleId: string, wallet: string): Promise<boolean> {
    const onchain = await (this.unlockService as OnchainUnlockService).checkOnchainAccess(
      articleId,
      wallet
    );
    if (onchain || !this.paysInUsdc()) return onchain;
    return signedUnlockRecorded(articleId, wallet, getCheckoutBaseUrl());
  }

  /**
   * USDC from a browser wallet: the reader signs, the server sends the
   * payment and pays the network fee, so the wallet needs no gas. If the
   * server can't send right now, the wallet pays on the unlock contract.
   */
  /** Set once this page passes the site check for the current article or writer. */
  private siteAllowedFor: string | null = null;

  /**
   * Wallet payments on this page run only on Open Paywall or the writer's
   * verified site. With no article (a subscribe-only button), the writer's
   * sites are checked.
   */
  private async assertPaymentSite(writer = ""): Promise<void> {
    const articleId = this.article?.id || "";
    const key = articleId ? `article:${articleId}` : writer ? `writer:${writer}` : "";
    if (key && this.siteAllowedFor === key) return;
    let allowed = false;
    try {
      allowed = await paymentSiteAllowed({
        baseUrl: getCheckoutBaseUrl(),
        articleId: articleId || undefined,
        writer: articleId ? undefined : writer,
        pageOrigin: window.location.origin,
      });
    } catch {
      throw new Error("Couldn't load payments. Check your connection and try again.");
    }
    if (!allowed) throw new Error(SITE_NOT_VERIFIED_MESSAGE);
    this.siteAllowedFor = key;
  }

  private async payUsdcFromWallet(address: string): Promise<{ txHash?: string }> {
    if (!this.article) throw new Error("Article not loaded.");
    const price = parseUsdAmount(this.price);
    const provider = this.walletManager.getProvider();
    if (!provider) throw new Error("No wallet connected. Connect your wallet and try again.");

    let balance: bigint | null = null;
    try {
      balance = await getUsdcBalance(address as Address);
    } catch {
      balance = null; // the server checks again before sending
    }
    if (balance != null && balance < price) {
      throw new Error(
        `Not enough USDC in this wallet. You need $${Number(this.price).toFixed(2)} USDC.`
      );
    }

    // The signature names the payment network, so the wallet must be on it
    // before it is asked to sign.
    let onNetwork = false;
    try {
      await this.walletManager.ensureChain(monadMainnet);
      const id = (await provider.request({ method: "eth_chainId" })) as string;
      onNetwork = parseInt(String(id), 16) === monadMainnet.id;
    } catch {
      onNetwork = false;
    }
    if (!onNetwork) throw new Error(WRONG_NETWORK_MESSAGE);

    const account = address as Address;
    let result;
    try {
      result = await paySignedUnlock({
        articleId: this.article.id,
        reader: address,
        contract: this.articleContract() as Address,
        expectedPrice: price,
        apiBase: getCheckoutBaseUrl(),
        signTypedData: (typed) =>
          createWalletClient({
            account,
            chain: monadMainnet,
            transport: custom(provider),
          }).signTypedData({ account, ...typed }),
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (/reject|denied|cancel/i.test(msg)) throw new Error("Payment cancelled.");
      throw e;
    }
    if (result.ok) {
      // The server recorded this purchase.
      this.serverEntitledFor = address.toLowerCase();
      return { txHash: result.txHash };
    }
    if (result.fallback) {
      const record = await (this.unlockService as OnchainUnlockService).unlockWithUsdc(
        this.article.id,
        address,
        price,
        this.embedSig || undefined
      );
      return { txHash: record.txHash };
    }
    throw new Error(result.message);
  }

  private async connect() {
    if (!this.article) {
      this.loadArticle();
      if (!this.article) return;
    }

    // A reader who already has access must never be charged again here, and a
    // cancelled wallet prompt must not hide what they already unlocked.
    const wasAddress = (this.wallet.address || "").toLowerCase();
    const wasUnlocked = this.unlocked;
    this.loading = true;
    this.error = null;
    if (!wasUnlocked) this.txHash = null;

    try {
      if (this.walletConnectProjectId) {
        this.walletManager.setWalletConnectProjectId(this.walletConnectProjectId);
      }

      const s = await this.walletManager.connect();
      this.wallet = s;
      this.bindOnchainProvider();

      // Ensure wallet is on Monad for on-chain payments (skip if already there).
      if (this.isOnchain) {
        try {
          await this.walletManager.ensureChain(monadMainnet);
        } catch {
          throw new Error(WRONG_NETWORK_MESSAGE);
        }
      }

      const address = s.address!;
      const sameAccount = address.toLowerCase() === wasAddress;

      // Decide whether payment is needed.
      // On-chain mode: authoritative check against the contract.
      // Demo mode: check local cache only.
      await this.applyServerAccess({ interactive: true });
      if (this.unlocked || (wasUnlocked && sameAccount)) {
        this.unlocked = true;
        await this.fetchBodyIfNeeded();
        this.emit("mon:connected", s);
        return;
      }
      if (!this.canPurchase) {
        throw new Error("This article is subscribe-only. Subscribe to the writer to read it.");
      }

      let needsPayment: boolean;
      if (this.isOnchain) {
        needsPayment = !(await this.paidFor(
          this.article.id,
          address
        ));
      } else {
        needsPayment = !this.unlockService.hasAccess(this.article.id, address);
      }

      if (needsPayment) {
        if (this.isOnchain) await this.assertPaymentSite();
        if (this.paysInUsdc() && this.isOnchain) {
          const paid = await this.payUsdcFromWallet(address);
          if (paid.txHash) this.txHash = paid.txHash;
          this.emit("mon:unlocked", {
            article: this.article,
            record: {
              articleId: this.article.id,
              wallet: address,
              unlockedAt: Date.now(),
              mode: "onchain" as const,
              txHash: paid.txHash,
            },
          });
        } else {
          const record = await this.unlockService.unlock(
            this.article.id,
            address,
            this.article.priceMon,
            this.embedSig || undefined
          );
          if (record.txHash) this.txHash = record.txHash;
          this.emit("mon:unlocked", { article: this.article, record });
        }
      }

      this.unlocked = true;

      // Phase 1.3: double-check on-chain after a fresh payment
      if (this.isOnchain) {
        await this.verifyOnchain();
      }

      // If no slotted body was provided, fetch it from the service now that we are unlocked
      await this.fetchBodyIfNeeded();

      this.emit("mon:connected", s);
    } catch (e) {
      this.error = e instanceof Error ? e.message : "Could not connect wallet.";
      if (!wasUnlocked) this.unlocked = false;
    } finally {
      this.loading = false;
    }
  }

  override render() {
    if (!this.article && !this.error) {
      return html`<div class="mon-card p-6 text-sm text-stone-500">Loading…</div>`;
    }
    if (!this.article) {
      return html`
        <div class="mon-card p-6">
          <p class="text-sm font-medium text-red-600">Setup needed</p>
          <p class="mt-2 text-sm text-stone-600">${this.error}</p>
        </div>
      `;
    }

    const a = this.article;
    const asset = resolvePaymentAsset({
      explicit: this.paymentAsset,
      contract: this.articleContract(),
    });
    const { label: priceLabel } = this.priceDisplay();
    const paidLine = this.txHash
      ? html`· <a href="https://monadvision.com/tx/${this.txHash}" target="_blank" class="underline">Paid ${priceLabel} ↗</a>`
      : html`· Paid ${priceLabel}`;

    return html`
      <article class="mon-card ${classMap({ dark: this.theme === "dark" })}">
        <header class="border-b border-stone-100 px-6 py-5 dark:border-zinc-800">
          <p class="mon-badge mb-2">
            ${this.unlocked
              ? "Unlocked"
              : this.canPurchase
                ? `Unlock with ${asset === "usdc" ? "USDC" : "MON"}${
                    this.cardOfferedForPrice() ? " or card" : ""
                  }`
                : "Subscribe to this writer"}
          </p>
          <h1 class="font-serif text-2xl font-semibold leading-tight" style="color:#000">${a.title}</h1>
          <p class="mt-2 text-sm text-black dark:text-zinc-400">
            ${a.author}${this.publishedLabel()}
          </p>
        </header>

        <div class="px-6 py-5">
          ${this.error
            ? html`<p class="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">${this.error}</p>`
            : nothing}

          ${this.unlocked
            ? html`
                ${this.renderTeaser(a.teaser, "mon-teaser mon-teaser--unlocked mb-6 text-base")}
                ${this.renderBody(this.fetchedBody || a.body)}
                ${this.expressNote
                  ? html`<p class="mon-express-paid" role="status"><strong>Unlocked. Enjoy the read.</strong> ${this.expressNote}</p>`
                  : nothing}
                <div class="mon-download-row">
                  <button
                    type="button"
                    class="mon-btn mon-btn-secondary"
                    ?disabled=${this.downloadBusy}
                    @click=${() => this.downloadArticle()}
                  >
                    ${this.downloadBusy ? "Preparing…" : "Download"}
                  </button>
                  <span class="mon-download-note">Free with your unlock</span>
                </div>
                ${this.renderReceiptMint()}
                <p class="mt-6 text-xs text-black">
                  ${this.accessReason === "subscription"
                    ? "Unlocked with subscription"
                    : "Unlocked"}${this.unlockedStatusLabel()}
                  ${this.accessReason === "subscription" ? nothing : paidLine}
                </p>
              `
            : html`
                ${this.renderTeaser(a.teaser, "mon-title-box mon-teaser")}
                <div class="mon-paybox">
                  ${this.isOnchain
                    ? nothing
                    : html`<p class="mon-paybox__note">Demo: connect wallet to read the rest (payment simulated).</p>`}
                  <div>${this.renderUnlockActions()}</div>
                </div>
              `}
        </div>
      </article>
    `;
  }
}

/**
 * Open Paywall alias — same component, second tag name.
 * Custom Elements require a distinct constructor per tag, so subclass.
 */
@customElement("open-paywall")
export class OpenPaywall extends MonUnlock {}

declare global {
  interface HTMLElementTagNameMap {
    "mon-unlock": MonUnlock;
    "open-paywall": OpenPaywall;
  }
}
