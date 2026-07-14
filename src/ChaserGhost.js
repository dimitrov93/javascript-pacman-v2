// src/ChaserGhost.js
// -----------------------------------------------------------------------------
// Дух-преследвач. Същият интерфейс като Enemy (draw, collideWith, x, y),
// така че Game.js и Pacman.#eatGhost работят с него без промени.
//
// Поведение: на всяко подравняване с тайл избира посоката, която го доближава
// до pacman (manhattan разстояние). При активен power dot — бяга в обратната
// посока. `aggro` е шансът да играе умно; останалото е случайно, за да е
// победим.
//
// Рисува се с hue-rotate, за да се различава визуално от случайните духове.
// -----------------------------------------------------------------------------
import MovingDirection from "./MovingDirection.js";

export default class ChaserGhost {
  constructor(x, y, tileSize, velocity, tileMap) {
    this.x = x;
    this.y = y;
    this.tileSize = tileSize;
    this.velocity = velocity;
    this.tileMap = tileMap;

    this.aggro = 0.85;
    this.movingDirection = null;

    this.scaredAboutToExpireDefault = 10;
    this.scaredAboutToExpire = this.scaredAboutToExpireDefault;

    this.#loadImages();
  }

  draw(ctx, pause, pacman) {
    if (!pause) {
      this.#move(pacman);
    }
    this.#setImage(ctx, pacman);
  }

  collideWith(pacman) {
    const size = this.tileSize / 2;
    return (
      this.x < pacman.x + size &&
      this.x + size > pacman.x &&
      this.y < pacman.y + size &&
      this.y + size > pacman.y
    );
  }

  #move(pacman) {
    // Уплашен дух бяга на половин скорост (прескача всеки втори кадър) —
    // иначе при еднаква скорост е нехващаем и power dot-ът е безполезен.
    if (pacman.powerDotActive) {
      this.frightenedSkip = !this.frightenedSkip;
      if (this.frightenedSkip) return;
    }

    const aligned =
      Number.isInteger(this.x / this.tileSize) &&
      Number.isInteger(this.y / this.tileSize);

    if (aligned) {
      this.movingDirection = this.#chooseDirection(pacman);
    }

    if (
      this.movingDirection != null &&
      !this.tileMap.didCollideWithEnv(this.x, this.y, this.movingDirection)
    ) {
      switch (this.movingDirection) {
        case MovingDirection.up:
          this.y -= this.velocity;
          break;
        case MovingDirection.down:
          this.y += this.velocity;
          break;
        case MovingDirection.left:
          this.x -= this.velocity;
          break;
        case MovingDirection.right:
          this.x += this.velocity;
          break;
      }
    }
  }

  #chooseDirection(pacman) {
    const all = [
      MovingDirection.up,
      MovingDirection.down,
      MovingDirection.left,
      MovingDirection.right,
    ];

    const open = all.filter(
      (d) => !this.tileMap.didCollideWithEnv(this.x, this.y, d)
    );
    if (open.length === 0) return null;

    // Не се обръща на 180°, освен ако е в задънена улица.
    const opposite = {
      [MovingDirection.up]: MovingDirection.down,
      [MovingDirection.down]: MovingDirection.up,
      [MovingDirection.left]: MovingDirection.right,
      [MovingDirection.right]: MovingDirection.left,
    };
    let options = open;
    if (this.movingDirection != null && open.length > 1) {
      options = open.filter((d) => d !== opposite[this.movingDirection]);
      if (options.length === 0) options = open;
    }

    if (Math.random() > this.aggro) {
      return options[Math.floor(Math.random() * options.length)];
    }

    const flee = pacman.powerDotActive;
    const dist = (d) => {
      let nx = this.x;
      let ny = this.y;
      if (d === MovingDirection.up) ny -= this.tileSize;
      if (d === MovingDirection.down) ny += this.tileSize;
      if (d === MovingDirection.left) nx -= this.tileSize;
      if (d === MovingDirection.right) nx += this.tileSize;
      return Math.abs(nx - pacman.x) + Math.abs(ny - pacman.y);
    };

    options.sort((a, b) => (flee ? dist(b) - dist(a) : dist(a) - dist(b)));
    return options[0];
  }

  #setImage(ctx, pacman) {
    if (pacman.powerDotActive) {
      // Уплашен — изглежда като останалите, играчът чете състоянието еднакво.
      if (pacman.powerDotAboutToExpire) {
        this.scaredAboutToExpire--;
        if (this.scaredAboutToExpire <= 0) {
          this.scaredAboutToExpire = this.scaredAboutToExpireDefault;
          this.image =
            this.image === this.scaredGhost ? this.scaredGhost2 : this.scaredGhost;
        }
      } else {
        this.image = this.scaredGhost;
      }
      ctx.drawImage(this.image, this.x, this.y, this.tileSize, this.tileSize);
      return;
    }

    // Нормален: с изместен цвят, за да личи, че е преследвач.
    ctx.save();
    ctx.filter = "hue-rotate(240deg) saturate(1.5)";
    ctx.drawImage(this.normalGhost, this.x, this.y, this.tileSize, this.tileSize);
    ctx.restore();
  }

  #loadImages() {
    this.normalGhost = new Image();
    this.normalGhost.src = "images/ghost.png";

    this.scaredGhost = new Image();
    this.scaredGhost.src = "images/scaredGhost.png";

    this.scaredGhost2 = new Image();
    this.scaredGhost2.src = "images/scaredGhost2.png";

    this.image = this.normalGhost;
  }
}
