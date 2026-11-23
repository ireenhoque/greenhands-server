# 🌱 GreenHands — Backend API

GreenHands Server is the backend API for GreenHands, a community-driven social development platform designed to connect people with volunteer opportunities and community-service initiatives.

Built with Node.js and Express.js, the backend provides server-side functionality for user authentication, community event management, and application data operations, with MongoDB integration for data persistence.

## 🌐 Live API

- **Backend API:** [GreenHands Server](https://greenhands-server.vercel.app/)
- **Frontend Application:** [GreenHands Client](https://greenhands-frontend.vercel.app/)

## ✨ Key Features

- **RESTful API:** Provides backend endpoints for frontend application functionality.
- **Authentication:** Supports user authentication and session management.
- **Event Management:** Handles community event creation, retrieval, and management.
- **Event Discovery:** Provides event data for browsing and filtering.
- **Database Integration:** MongoDB integration for storing and retrieving application data.
- **Request Handling:** Processes client requests and returns structured API responses.
- **Frontend Integration:** Communicates with the GreenHands Next.js frontend.
- **Deployment:** Hosted on Vercel for production API access.

## 🛠️ Technology Stack

| Category | Technologies |
|---|---|
| Runtime | Node.js |
| Backend Framework | Express.js |
| Database | MongoDB |
| Authentication | Better Auth |
| Deployment | Vercel |

## 🏗️ Project Architecture

GreenHands follows a separated frontend and backend architecture.

- **Frontend:** Next.js application responsible for the user interface and user interactions.
- **Backend:** Express.js API responsible for server-side operations and business logic.
- **Database:** MongoDB for application data persistence.
- **Authentication:** Better Auth integration for user authentication.

## ⚙️ Getting Started

### Prerequisites

- Node.js
- npm
- MongoDB database

### 1. Clone the Repository

```bash
git clone https://github.com/ireenhoque/greenhands-server.git
```

### 2. Navigate to the Project Directory

```bash
cd greenhands-server
```

### 3. Install Dependencies

```bash
npm install
```

### 4. Configure Environment Variables

Create a `.env` file in the project root and configure the required environment variables.

Use the variable names from the project's environment configuration.

**Important:** Never commit your `.env` file or expose database credentials and authentication secrets.

### 5. Start the Development Server

```bash
npm run dev
```

Use the development command defined in `package.json` if it differs.

## 📜 Available Scripts

Check `package.json` for the available development, build, and production scripts.

## ☁️ Deployment

The backend is deployed on Vercel.

To deploy your own instance:

1. Import the GitHub repository into Vercel.
2. Configure the required environment variables.
3. Configure MongoDB database access.
4. Ensure the frontend origin is permitted by the backend CORS configuration.
5. Deploy the application and verify the API endpoints.

## 🔗 Related Repository

**Frontend Repository:** [GreenHands Client](https://github.com/ireenhoque/greenhands-client-)

## 👩‍💻 Author

**Ireen Hoque**

- GitHub: [@ireenhoque](https://github.com/ireenhoque)

---

GreenHands — Small Acts. Stronger Communities.
