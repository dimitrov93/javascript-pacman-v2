import MovingDirection from "./MovingDirection.js";

export default class Enemy {
  constructor(x, y, tileSize, velocity, tileMap) {
    (this.x = x),
      (this.y = y),
      (this.tileSize = tileSize),
      (this.velocity = velocity),
      (this.tileMap = tileMap);

    this.#loadImages();

    this.movingDirection = Math.floor(
      Math.random() * Object.keys(MovingDirection).length
    );

    this.directionTimerDefault = this.#random(10, 25);
    this.directionTimer = this.directionTimerDefault;

    this.scaredAboutToExpireDefault = 10; // how fast they will light
    this.scaredAboutToExpire = this.scaredAboutToExpireDefault;
  }

  draw(ctx, pause, pacman) {
    if (!pause) {
      this.#move(pacman);
      this.#changeDirection();
    }
    this.#setImage(ctx, pacman);
  }

  collideWith(pacman) {
    const size = this.tileSize / 2;
    if (
      this.x < pacman.x + size &&
      this.x + size > pacman.x &&
      this.y < pacman.y + size &&
      this.y + size > pacman.y
    ) {
      return true
    } else {
      return false
    }
  }

  #setImage(ctx, pacman) {
    if (pacman.powerDotActive) {
      this.#setImageWhenPowerDotIsActive(pacman);
    } else {
      this.image = this.normalGhost;
    }
    ctx.drawImage(this.image, this.x, this.y, this.tileSize, this.tileSize);
  }

  #setImageWhenPowerDotIsActive(pacman) {
    if (pacman.powerDotAboutToExpire) {
      this.scaredAboutToExpire--;
      if (this.scaredAboutToExpire === 0) {
        this.scaredAboutToExpire = this.scaredAboutToExpireDefault;
        if (this.image === this.scaredGhost) {
          this.image = this.scaredGhost2;
        } else {
          this.image = this.scaredGhost;
        }
      }
    } else {
      this.image = this.scaredGhost;
    }
  }

  #changeDirection() {
    this.directionTimer--;
    let newMoveDirection = null;
    if (this.directionTimer == 0) {
      this.directionTimer = this.directionTimerDefault;
      newMoveDirection = Math.floor(
        Math.random() * Object.keys(MovingDirection).length
      );
    }

    if (newMoveDirection != null && this.MovingDirection != newMoveDirection) {
      if (
        Number.isInteger(this.x / this.tileSize) &&
        Number.isInteger(this.y / this.tileSize)
      ) {
        if (!this.tileMap.didCollideWithEnv(this.x, this.y, newMoveDirection)) {
          this.MovingDirection = newMoveDirection;
        }
      }
    }
  }

  #move(pacman) {
    // Класическо правило: уплашен дух се движи на половин скорост.
    // Прескачаме всеки втори кадър вместо да пипаме velocity — смяна на
    // скоростта по средата на тайл чупи подравняването и духът минава
    // през стени.
    if (pacman.powerDotActive) {
      this.frightenedSkip = !this.frightenedSkip;
      if (this.frightenedSkip) return;
    }

    if (!this.tileMap.didCollideWithEnv(this.x, this.y, this.MovingDirection)) {
      switch (this.MovingDirection) {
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

  #random(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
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
