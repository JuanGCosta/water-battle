const WATER_BATTLE_VERSION = "3.2.0";
console.info(`[Water Battle] versão ${WATER_BATTLE_VERSION}`);
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInAnonymously
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import {
  getDatabase,
  get,
  onValue,
  push,
  ref,
  remove,
  runTransaction,
  serverTimestamp,
  set,
  update
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-database.js";

const SESSION_KEY = "waterBattleOnlineSession";
const PROFILE_KEY = "waterBattleOnlineProfile";
const ROOM_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_ACTIVITY_ITEMS = 80;

let auth = null;
let database = null;
let currentUser = null;
let roomCode = "";
let mySlot = "";
let roomData = null;
let unsubscribeRoom = null;
let toastTimer = null;
let isWriting = false;

const elements = {
  configWarning: document.querySelector("#configWarning"),
  loadingScreen: document.querySelector("#loadingScreen"),
  homeScreen: document.querySelector("#homeScreen"),
  battleScreen: document.querySelector("#battleScreen"),
  roomHeaderActions: document.querySelector("#roomHeaderActions"),
  homeForm: document.querySelector("#homeForm"),
  myName: document.querySelector("#myName"),
  myGoal: document.querySelector("#myGoal"),
  roomCodeInput: document.querySelector("#roomCodeInput"),
  createRoomButton: document.querySelector("#createRoomButton"),
  joinRoomButton: document.querySelector("#joinRoomButton"),
  homeMessage: document.querySelector("#homeMessage"),
  roomCodeButton: document.querySelector("#roomCodeButton"),
  shareRoomButton: document.querySelector("#shareRoomButton"),
  backToMenuButton: document.querySelector("#backToMenuButton"),
  logoButton: document.querySelector("#logoButton"),
  connectionDot: document.querySelector("#connectionDot"),
  roomConnectionText: document.querySelector("#roomConnectionText"),
  roomHint: document.querySelector("#roomHint"),
  battleStatus: document.querySelector("#battleStatus"),
  battleLeader: document.querySelector("#battleLeader"),
  todayLabel: document.querySelector("#todayLabel"),
  activityList: document.querySelector("#activityList"),
  editProfileButton: document.querySelector("#editProfileButton"),
  profileDialog: document.querySelector("#profileDialog"),
  profileForm: document.querySelector("#profileForm"),
  editName: document.querySelector("#editName"),
  editGoal: document.querySelector("#editGoal"),
  closeProfileDialog: document.querySelector("#closeProfileDialog"),
  cancelProfileEdit: document.querySelector("#cancelProfileEdit"),
  toast: document.querySelector("#toast")
};

function isFirebaseConfigured(config) {
  if (!config || typeof config !== "object") return false;
  const required = [config.apiKey, config.authDomain, config.projectId, config.appId];
  return required.every(value => value && !String(value).includes("COLE_") && !String(value).includes("SEU_PROJETO"));
}

async function loadFirebaseConfig() {
  // No Firebase Hosting, usa a configuração oficial do projeto publicado.
  try {
    const response = await fetch(`/__/firebase/init.json?t=${Date.now()}`, { cache: "no-store" });
    if (response.ok) {
      const hostedConfig = await response.json();
      if (hostedConfig && hostedConfig.apiKey) {
        hostedConfig.databaseURL ||= "https://water-battlee-default-rtdb.firebaseio.com";
        console.info("[Water Battle] configuração carregada automaticamente do Firebase Hosting.");
        return hostedConfig;
      }
    }
  } catch (error) {
    console.warn("[Water Battle] não foi possível carregar /__/firebase/init.json; tentando arquivo local.", error);
  }

  // Fallback para teste local ou hospedagem fora do Firebase.
  const module = await import(`./firebase-config.js?t=${Date.now()}`);
  return module.firebaseConfig;
}

function getLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatMl(value) {
  return `${new Intl.NumberFormat("pt-BR").format(Number(value) || 0)} ml`;
}

function formatToday() {
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    day: "2-digit",
    month: "short"
  }).format(new Date());
}

function sanitizeName(name) {
  return String(name || "").trim().replace(/\s+/g, " ").slice(0, 18);
}

function normalizeRoomCode(value) {
  return String(value || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
}

function generateRoomCode() {
  let code = "";
  for (let index = 0; index < 6; index += 1) {
    code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
  }
  return code;
}

function getProfileFromForm() {
  return {
    name: sanitizeName(elements.myName.value),
    goal: Number(elements.myGoal.value)
  };
}

function validateProfile(profile) {
  if (!profile.name) return "Digite seu nome.";
  if (!Number.isFinite(profile.goal) || profile.goal < 500 || profile.goal > 6000) {
    return "Escolha uma meta entre 500 e 6.000 ml.";
  }
  return "";
}

function saveProfile(profile) {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
}

function loadSavedProfile() {
  try {
    const profile = JSON.parse(localStorage.getItem(PROFILE_KEY));
    if (!profile) return;
    elements.myName.value = sanitizeName(profile.name);
    elements.myGoal.value = Number(profile.goal) || 2000;
  } catch (error) {
    console.warn("Perfil local inválido.", error);
  }
}

function saveSession() {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ roomCode, mySlot }));
}

function loadSession() {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY));
    if (!session?.roomCode || !session?.mySlot) return null;
    return {
      roomCode: normalizeRoomCode(session.roomCode),
      mySlot: session.mySlot === "guest" ? "guest" : "host"
    };
  } catch (error) {
    return null;
  }
}

function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

function setHomeMessage(message, isError = false) {
  elements.homeMessage.textContent = message;
  elements.homeMessage.classList.toggle("error", isError);
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.remove("show"), 2400);
}

function setBusy(isBusy, message = "") {
  isWriting = isBusy;
  elements.createRoomButton.disabled = isBusy;
  elements.joinRoomButton.disabled = isBusy;
  document.querySelectorAll("[data-water], [data-add-custom], [data-undo], [data-reset]").forEach(button => {
    button.disabled = isBusy;
  });
  if (message) setHomeMessage(message);
}

function showScreen(screen) {
  elements.loadingScreen.classList.toggle("hidden", screen !== "loading");
  elements.homeScreen.classList.toggle("hidden", screen !== "home");
  elements.battleScreen.classList.toggle("hidden", screen !== "battle");
  elements.roomHeaderActions.classList.toggle("hidden", screen !== "battle");
}

function getEffectiveCurrent(player) {
  if (!player || player.dayKey !== getLocalDateKey()) return 0;
  return Number(player.current) || 0;
}

function getPercent(player) {
  if (!player?.goal) return 0;
  return Math.min((getEffectiveCurrent(player) / Number(player.goal)) * 100, 100);
}

function getShareUrl() {
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = "";
  url.searchParams.set("room", roomCode);
  return url.toString();
}

async function copyText(text, successMessage) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMessage);
  } catch (error) {
    window.prompt("Copie o texto abaixo:", text);
  }
}

async function ensureAnonymousUser() {
  if (auth.currentUser) {
    currentUser = auth.currentUser;
    return currentUser;
  }

  const credential = await signInAnonymously(auth);
  currentUser = credential.user;
  return currentUser;
}

async function createUniqueRoomCode() {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = generateRoomCode();
    const snapshot = await get(ref(database, `rooms/${candidate}`));
    if (!snapshot.exists()) return candidate;
  }
  throw new Error("Não foi possível gerar um código livre. Tente novamente.");
}

async function createRoom() {
  if (isWriting) return;
  const profile = getProfileFromForm();
  const validationMessage = validateProfile(profile);
  if (validationMessage) {
    setHomeMessage(validationMessage, true);
    return;
  }

  setBusy(true, "Criando a sala...");

  try {
    await ensureAnonymousUser();
    const newRoomCode = await createUniqueRoomCode();
    const today = getLocalDateKey();

    const roomUpdate = {};
    roomUpdate[`rooms/${newRoomCode}/createdAt`] = serverTimestamp();
    roomUpdate[`rooms/${newRoomCode}/players/host`] = {
      uid: currentUser.uid,
      name: profile.name,
      goal: profile.goal,
      current: 0,
      dayKey: today,
      lastSeen: serverTimestamp()
    };

    await update(ref(database), roomUpdate);

    roomCode = newRoomCode;
    mySlot = "host";
    saveProfile(profile);
    saveSession();
    listenToRoom();
    showToast("Sala criada! Envie o código para seu amigo.");
  } catch (error) {
    console.error(error);
    setHomeMessage(getFriendlyError(error), true);
  } finally {
    setBusy(false);
  }
}

async function joinRoom() {
  if (isWriting) return;
  const profile = getProfileFromForm();
  const validationMessage = validateProfile(profile);
  const code = normalizeRoomCode(elements.roomCodeInput.value);

  if (validationMessage) {
    setHomeMessage(validationMessage, true);
    return;
  }
  if (code.length !== 6) {
    setHomeMessage("Digite o código de seis caracteres.", true);
    return;
  }

  setBusy(true, "Entrando na batalha...");

  try {
    await ensureAnonymousUser();
    const roomReference = ref(database, `rooms/${code}`);
    const snapshot = await get(roomReference);

    if (!snapshot.exists()) {
      throw new Error("ROOM_NOT_FOUND");
    }

    const data = snapshot.val();
    const hostUid = data.players?.host?.uid;
    const guestUid = data.players?.guest?.uid;

    if (hostUid === currentUser.uid) {
      mySlot = "host";
      await update(ref(database, `rooms/${code}/players/host`), {
        name: profile.name,
        goal: profile.goal,
        lastSeen: serverTimestamp()
      });
    } else if (guestUid === currentUser.uid) {
      mySlot = "guest";
      await update(ref(database, `rooms/${code}/players/guest`), {
        name: profile.name,
        goal: profile.goal,
        lastSeen: serverTimestamp()
      });
    } else if (!guestUid) {
      mySlot = "guest";
      await set(ref(database, `rooms/${code}/players/guest`), {
        uid: currentUser.uid,
        name: profile.name,
        goal: profile.goal,
        current: 0,
        dayKey: getLocalDateKey(),
        lastSeen: serverTimestamp()
      });
    } else {
      throw new Error("ROOM_FULL");
    }

    roomCode = code;
    saveProfile(profile);
    saveSession();
    listenToRoom();
    showToast("Você entrou na batalha!");
  } catch (error) {
    console.error(error);
    setHomeMessage(getFriendlyError(error), true);
  } finally {
    setBusy(false);
  }
}

async function resumeSession(session) {
  try {
    await ensureAnonymousUser();
    roomCode = session.roomCode;
    mySlot = session.mySlot;

    const snapshot = await get(ref(database, `rooms/${roomCode}`));
    const room = snapshot.val();
    const savedPlayer = room?.players?.[mySlot];

    if (!snapshot.exists() || savedPlayer?.uid !== currentUser.uid) {
      throw new Error("SESSION_INVALID");
    }

    listenToRoom();
  } catch (error) {
    console.warn("Não foi possível restaurar a sala.", error);
    clearSession();
    roomCode = "";
    mySlot = "";
    showScreen("home");
  }
}

function listenToRoom() {
  if (unsubscribeRoom) unsubscribeRoom();

  showScreen("battle");
  elements.roomCodeButton.textContent = roomCode;
  elements.todayLabel.textContent = formatToday();
  elements.roomConnectionText.textContent = "Conectando à sala...";
  elements.roomHint.textContent = "Sincronizando o placar";
  elements.connectionDot.classList.remove("online");

  unsubscribeRoom = onValue(
    ref(database, `rooms/${roomCode}`),
    snapshot => {
      if (!snapshot.exists()) {
        showToast("Esta sala não existe mais.");
        leaveRoom();
        return;
      }

      roomData = snapshot.val();
      const ownPlayer = roomData.players?.[mySlot];
      if (!ownPlayer || ownPlayer.uid !== currentUser.uid) {
        showToast("Você não faz mais parte desta sala.");
        leaveRoom();
        return;
      }

      elements.connectionDot.classList.add("online");
      elements.roomConnectionText.textContent = "Placar sincronizado";
      elements.roomHint.textContent = roomData.players?.guest
        ? "Os dois jogadores estão na sala"
        : "Aguardando o segundo jogador";

      renderBattle();
      resetOwnProgressForNewDay();
      updateLastSeen();
    },
    error => {
      console.error(error);
      elements.connectionDot.classList.remove("online");
      elements.roomConnectionText.textContent = "Falha na conexão";
      elements.roomHint.textContent = getFriendlyError(error);
    }
  );
}

function renderBattle() {
  const host = roomData.players?.host || null;
  const guest = roomData.players?.guest || null;

  renderPlayer("host", host);
  renderPlayer("guest", guest);
  renderLeader(host, guest);
  renderActivity(roomData.activity || {});
  updateControlVisibility(Boolean(guest));
}

function renderPlayer(slot, player) {
  const nameElement = document.querySelector(`#${slot}Name`);
  const currentElement = document.querySelector(`#${slot}Current`);
  const goalElement = document.querySelector(`#${slot}Goal`);
  const percentElement = document.querySelector(`#${slot}Percent`);
  const progressElement = document.querySelector(`#${slot}Progress`);
  const card = document.querySelector(`[data-slot="${slot}"]`);
  const isOwn = slot === mySlot;

  if (!player) {
    nameElement.textContent = "Esperando amigo...";
    currentElement.textContent = "0 ml";
    goalElement.textContent = "de 2.000 ml";
    percentElement.textContent = "0%";
    progressElement.style.width = "0%";
    card.classList.add("waiting-card");
    document.querySelector(`#${slot}Tag`).textContent = slot === "host" ? "JOGADOR 1" : "JOGADOR 2";
    return;
  }

  const current = getEffectiveCurrent(player);
  const percent = getPercent(player);
  nameElement.textContent = player.name;
  currentElement.textContent = formatMl(current);
  goalElement.textContent = `de ${formatMl(player.goal)}`;
  percentElement.textContent = `${Math.round(percent)}%`;
  progressElement.style.width = `${percent}%`;
  card.classList.remove("waiting-card");
  document.querySelector(`#${slot}Tag`).textContent = isOwn ? "VOCÊ" : (slot === "host" ? "JOGADOR 1" : "JOGADOR 2");
}

function renderLeader(host, guest) {
  document.querySelectorAll(".player-card").forEach(card => card.classList.remove("is-leading"));

  if (!guest) {
    elements.battleStatus.textContent = "Sua sala está pronta.";
    elements.battleLeader.textContent = "Convide seu amigo para começar";
    return;
  }

  const hostPercent = getPercent(host);
  const guestPercent = getPercent(guest);

  if (hostPercent === 100 && guestPercent === 100) {
    elements.battleStatus.textContent = "Os dois completaram a meta!";
    elements.battleLeader.textContent = "Empate perfeito 💧";
    return;
  }

  if (Math.abs(hostPercent - guestPercent) < 0.01) {
    elements.battleStatus.textContent = "A batalha está equilibrada.";
    elements.battleLeader.textContent = "Empate";
    return;
  }

  const winningSlot = hostPercent > guestPercent ? "host" : "guest";
  const winningPlayer = roomData.players[winningSlot];
  const difference = Math.round(Math.abs(hostPercent - guestPercent));

  document.querySelector(`[data-slot="${winningSlot}"]`).classList.add("is-leading");
  elements.battleStatus.textContent = `${winningPlayer.name} está na frente por ${difference} ponto${difference === 1 ? "" : "s"} percentual${difference === 1 ? "" : "is"}.`;
  elements.battleLeader.textContent = hostPercent === 100 || guestPercent === 100
    ? `${winningPlayer.name} completou a meta! 🏆`
    : `${winningPlayer.name} está vencendo`;
}

function renderActivity(activityObject) {
  elements.activityList.innerHTML = "";
  const today = getLocalDateKey();
  const activity = Object.entries(activityObject)
    .map(([id, item]) => ({ id, ...item }))
    .filter(item => item.dayKey === today)
    .sort((first, second) => Number(second.createdAt || 0) - Number(first.createdAt || 0))
    .slice(0, 10);

  if (!activity.length) {
    const emptyItem = document.createElement("li");
    emptyItem.className = "empty-activity";
    emptyItem.textContent = "Nenhum copo registrado hoje.";
    elements.activityList.appendChild(emptyItem);
    return;
  }

  activity.forEach(item => {
    const listItem = document.createElement("li");
    const message = document.createElement("strong");
    const time = document.createElement("span");
    const currentName = roomData.players?.[item.slot]?.name || item.playerName || "Jogador";

    message.textContent = `${currentName} bebeu ${formatMl(item.amount)}`;
    time.textContent = item.clientTime || "Agora";
    listItem.append(message, time);
    elements.activityList.appendChild(listItem);
  });
}

function updateControlVisibility(hasGuest) {
  ["host", "guest"].forEach(slot => {
    const controls = document.querySelector(`[data-controls="${slot}"]`);
    const note = document.querySelector(`[data-opponent-note="${slot}"]`);
    const playerExists = Boolean(roomData.players?.[slot]);
    const isOwn = slot === mySlot;

    controls.classList.toggle("hidden", !isOwn || !playerExists);
    note.classList.toggle("hidden", isOwn && playerExists);

    if (!playerExists) {
      note.textContent = "Envie o código da sala para seu amigo entrar.";
    } else if (!isOwn) {
      note.textContent = "Somente este jogador pode registrar água neste cartão.";
    }
  });

  elements.shareRoomButton.classList.toggle("attention", !hasGuest);
}

async function addWater(amount) {
  if (isWriting || !roomData?.players?.[mySlot]) return;
  const numericAmount = Number(amount);

  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    showToast("Digite uma quantidade válida.");
    return;
  }
  if (numericAmount > 2000) {
    showToast("Registre no máximo 2.000 ml por vez.");
    return;
  }

  setBusy(true);
  const playerReference = ref(database, `rooms/${roomCode}/players/${mySlot}`);

  try {
    const result = await runTransaction(playerReference, player => {
      if (!player || player.uid !== currentUser.uid) return;
      const today = getLocalDateKey();
      if (player.dayKey !== today) {
        player.current = 0;
        player.dayKey = today;
      }
      player.current = Math.max(0, Number(player.current) || 0) + numericAmount;
      player.lastSeen = Date.now();
      return player;
    });

    if (!result.committed) throw new Error("WRITE_CANCELLED");

    const activityReference = push(ref(database, `rooms/${roomCode}/activity`));
    await set(activityReference, {
      uid: currentUser.uid,
      slot: mySlot,
      playerName: roomData.players[mySlot].name,
      amount: numericAmount,
      dayKey: getLocalDateKey(),
      createdAt: serverTimestamp(),
      clientTime: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    });

    showToast(`${formatMl(numericAmount)} adicionados!`);
    trimOldActivity();
  } catch (error) {
    console.error(error);
    showToast(getFriendlyError(error));
  } finally {
    setBusy(false);
  }
}

async function undoLastWater() {
  if (isWriting || !roomData?.activity) {
    showToast("Não há registro para desfazer.");
    return;
  }

  const latestOwnEntry = Object.entries(roomData.activity)
    .map(([id, item]) => ({ id, ...item }))
    .filter(item => item.uid === currentUser.uid && item.slot === mySlot && item.dayKey === getLocalDateKey())
    .sort((first, second) => Number(second.createdAt || 0) - Number(first.createdAt || 0))[0];

  if (!latestOwnEntry) {
    showToast("Não há registro para desfazer.");
    return;
  }

  setBusy(true);

  try {
    const playerReference = ref(database, `rooms/${roomCode}/players/${mySlot}`);
    await runTransaction(playerReference, player => {
      if (!player || player.uid !== currentUser.uid) return;
      player.current = Math.max(0, Number(player.current || 0) - Number(latestOwnEntry.amount || 0));
      player.lastSeen = Date.now();
      return player;
    });
    await remove(ref(database, `rooms/${roomCode}/activity/${latestOwnEntry.id}`));
    showToast("Último registro desfeito.");
  } catch (error) {
    console.error(error);
    showToast(getFriendlyError(error));
  } finally {
    setBusy(false);
  }
}

async function resetOwnWater() {
  if (!window.confirm("Deseja zerar somente a sua água registrada hoje?")) return;
  setBusy(true);

  try {
    await update(ref(database, `rooms/${roomCode}/players/${mySlot}`), {
      current: 0,
      dayKey: getLocalDateKey(),
      lastSeen: serverTimestamp()
    });

    const removals = {};
    Object.entries(roomData.activity || {}).forEach(([id, item]) => {
      if (item.uid === currentUser.uid && item.slot === mySlot && item.dayKey === getLocalDateKey()) {
        removals[`rooms/${roomCode}/activity/${id}`] = null;
      }
    });
    if (Object.keys(removals).length) await update(ref(database), removals);
    showToast("Sua água de hoje foi zerada.");
  } catch (error) {
    console.error(error);
    showToast(getFriendlyError(error));
  } finally {
    setBusy(false);
  }
}

async function resetOwnProgressForNewDay() {
  const player = roomData?.players?.[mySlot];
  if (!player || player.dayKey === getLocalDateKey() || isWriting) return;

  try {
    await update(ref(database, `rooms/${roomCode}/players/${mySlot}`), {
      current: 0,
      dayKey: getLocalDateKey(),
      lastSeen: serverTimestamp()
    });
  } catch (error) {
    console.warn("Não foi possível iniciar o novo dia.", error);
  }
}

let lastSeenUpdate = 0;
async function updateLastSeen() {
  if (Date.now() - lastSeenUpdate < 60000) return;
  lastSeenUpdate = Date.now();
  try {
    await update(ref(database, `rooms/${roomCode}/players/${mySlot}`), {
      lastSeen: serverTimestamp()
    });
  } catch (error) {
    console.warn("Falha ao atualizar presença.", error);
  }
}

async function trimOldActivity() {
  const entries = Object.entries(roomData?.activity || {})
    .map(([id, item]) => ({ id, ...item }))
    .sort((first, second) => Number(second.createdAt || 0) - Number(first.createdAt || 0));

  if (entries.length <= MAX_ACTIVITY_ITEMS) return;
  const removals = {};
  entries.slice(MAX_ACTIVITY_ITEMS).forEach(item => {
    if (item.uid === currentUser.uid) {
      removals[`rooms/${roomCode}/activity/${item.id}`] = null;
    }
  });
  if (Object.keys(removals).length) await update(ref(database), removals);
}

function openProfileDialog() {
  const ownPlayer = roomData?.players?.[mySlot];
  if (!ownPlayer) return;
  elements.editName.value = ownPlayer.name;
  elements.editGoal.value = ownPlayer.goal;
  elements.profileDialog.showModal();
}

async function saveProfileChanges(event) {
  event.preventDefault();
  const profile = {
    name: sanitizeName(elements.editName.value),
    goal: Number(elements.editGoal.value)
  };
  const validationMessage = validateProfile(profile);
  if (validationMessage) {
    showToast(validationMessage);
    return;
  }

  try {
    await update(ref(database, `rooms/${roomCode}/players/${mySlot}`), {
      name: profile.name,
      goal: profile.goal,
      lastSeen: serverTimestamp()
    });
    saveProfile(profile);
    elements.myName.value = profile.name;
    elements.myGoal.value = profile.goal;
    elements.profileDialog.close();
    showToast("Nome e meta atualizados.");
  } catch (error) {
    console.error(error);
    showToast(getFriendlyError(error));
  }
}

async function shareRoom() {
  const text = `Entre na minha batalha de água! Código: ${roomCode}`;
  const url = getShareUrl();

  if (navigator.share) {
    try {
      await navigator.share({ title: "Water Battle", text, url });
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }

  await copyText(`${text}\n${url}`, "Convite copiado!");
}

function leaveRoom() {
  const previousCode = roomCode;
  if (unsubscribeRoom) {
    unsubscribeRoom();
    unsubscribeRoom = null;
  }
  roomData = null;
  roomCode = "";
  mySlot = "";
  clearSession();
  elements.roomCodeInput.value = previousCode;
  showScreen("home");
  setHomeMessage("Edite seu nome e volte para a batalha");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function getFriendlyError(error) {
  const code = String(error?.code || error?.message || "ERRO_DESCONHECIDO");

  if (code.includes("ROOM_NOT_FOUND")) return "Sala não encontrada. Confira o código.";
  if (code.includes("ROOM_FULL")) return "Essa batalha já possui dois jogadores.";
  if (code.includes("permission-denied") || code.includes("PERMISSION_DENIED")) {
    return "Permissão negada pelo banco. Publique novamente as regras do Realtime Database.";
  }
  if (
    code.includes("auth/operation-not-allowed") ||
    code.includes("auth/admin-restricted-operation")
  ) {
    return "O login anônimo está desativado. Ative em Authentication → Método de login → Anônimo.";
  }
  if (code.includes("auth/configuration-not-found")) {
    return "O Firebase Authentication ainda não foi configurado neste projeto. Abra Authentication, clique em Começar e ative Anônimo.";
  }
  if (code.includes("auth/invalid-api-key") || code.includes("API_KEY_INVALID")) {
    return "A chave do Firebase não corresponde ao projeto water-battlee.";
  }
  if (code.includes("auth/unauthorized-domain")) {
    return "Este domínio não está autorizado no Firebase Authentication.";
  }
  if (code.includes("database/invalid-url") || code.includes("INVALID_URL")) {
    return "A URL do Realtime Database está incorreta no firebase-config.js.";
  }
  if (code.includes("auth/network-request-failed") || code.toLowerCase().includes("network")) {
    return "Não foi possível acessar o Firebase. Confira a internet e bloqueadores do navegador.";
  }
  if (code.includes("SESSION_INVALID")) return "A sessão salva não é mais válida.";

  return `Erro do Firebase (${WATER_BATTLE_VERSION}): ${code}`;
}

function bindEvents() {
  elements.createRoomButton.addEventListener("click", createRoom);
  elements.joinRoomButton.addEventListener("click", joinRoom);
  elements.homeForm.addEventListener("submit", event => event.preventDefault());

  elements.roomCodeInput.addEventListener("input", event => {
    event.target.value = normalizeRoomCode(event.target.value);
  });
  elements.roomCodeInput.addEventListener("keydown", event => {
    if (event.key === "Enter") joinRoom();
  });

  document.querySelectorAll("[data-water]").forEach(button => {
    button.addEventListener("click", () => addWater(Number(button.dataset.water)));
  });

  document.querySelectorAll("[data-add-custom]").forEach(button => {
    button.addEventListener("click", () => {
      const slot = button.dataset.addCustom;
      if (slot !== mySlot) return;
      const input = document.querySelector(`[data-custom-input="${slot}"]`);
      addWater(input.value);
      input.value = "";
    });
  });

  document.querySelectorAll("[data-custom-input]").forEach(input => {
    input.addEventListener("keydown", event => {
      if (event.key !== "Enter" || input.dataset.customInput !== mySlot) return;
      event.preventDefault();
      addWater(input.value);
      input.value = "";
    });
  });

  document.querySelectorAll("[data-undo]").forEach(button => {
    button.addEventListener("click", () => {
      if (button.dataset.undo === mySlot) undoLastWater();
    });
  });

  document.querySelectorAll("[data-reset]").forEach(button => {
    button.addEventListener("click", () => {
      if (button.dataset.reset === mySlot) resetOwnWater();
    });
  });

  elements.roomCodeButton.addEventListener("click", () => copyText(roomCode, "Código copiado!"));
  elements.shareRoomButton.addEventListener("click", shareRoom);
  elements.backToMenuButton.addEventListener("click", leaveRoom);
  elements.logoButton.addEventListener("click", () => {
    if (!elements.battleScreen.classList.contains("hidden")) leaveRoom();
  });

  elements.editProfileButton.addEventListener("click", openProfileDialog);
  elements.profileForm.addEventListener("submit", saveProfileChanges);
  elements.closeProfileDialog.addEventListener("click", () => elements.profileDialog.close());
  elements.cancelProfileEdit.addEventListener("click", () => elements.profileDialog.close());
}

async function initialize() {
  bindEvents();
  loadSavedProfile();
  elements.todayLabel.textContent = formatToday();

  const urlRoom = normalizeRoomCode(new URLSearchParams(window.location.search).get("room"));
  if (urlRoom) elements.roomCodeInput.value = urlRoom;

  let firebaseConfig;
  try {
    firebaseConfig = await loadFirebaseConfig();
  } catch (error) {
    console.error(error);
    elements.configWarning.classList.remove("hidden");
    showScreen("home");
    setHomeMessage("Não foi possível carregar a configuração do Firebase.", true);
    elements.createRoomButton.disabled = true;
    elements.joinRoomButton.disabled = true;
    return;
  }

  if (!isFirebaseConfigured(firebaseConfig)) {
    elements.configWarning.classList.remove("hidden");
    showScreen("home");
    setHomeMessage("Configure o Firebase antes de criar ou entrar em uma sala.", true);
    elements.createRoomButton.disabled = true;
    elements.joinRoomButton.disabled = true;
    return;
  }

  try {
    const app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    database = getDatabase(app);

    onAuthStateChanged(auth, user => {
      currentUser = user;
    });

    await ensureAnonymousUser();
    console.info(`[Water Battle] Firebase conectado. UID: ${currentUser?.uid || "indisponível"}`);
    const session = loadSession();
    if (session) {
      await resumeSession(session);
    } else {
      showScreen("home");
      if (urlRoom) setHomeMessage("Digite seu nome e toque em Entrar.");
    }
  } catch (error) {
    console.error(error);
    showScreen("home");
    setHomeMessage(getFriendlyError(error), true);
  }
}

initialize();
